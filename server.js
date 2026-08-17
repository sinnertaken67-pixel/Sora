const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'shared-data');
const UPLOAD_DIR = path.join(DATA_DIR, 'videos');
const DB_FILE = path.join(DATA_DIR, 'posts.json');
const MAX_UPLOAD = 500 * 1024 * 1024;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify({ entries: [] }, null, 2));

function readDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
  catch { return { entries: [] }; }
}
function writeDB(db) {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}
function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(data);
}
function noContent(res) { res.writeHead(204, { 'Access-Control-Allow-Origin': '*' }); res.end(); }
function bad(res, msg, status=400) { json(res, status, { error: msg }); }
function publicEntry(e, viewerId='') {
  return { id:e.id, status:e.status, ownerId:e.ownerId, description:e.description || '', likes:Number(e.likes||0), comments:Array.isArray(e.comments)?e.comments:[], createdAt:e.createdAt, videoUrl:'/media/'+encodeURIComponent(e.filename), liked:viewerId ? Array.isArray(e.likedBy) && e.likedBy.includes(viewerId) : false };
}
function readBody(req, limit=2*1024*1024) {
  return new Promise((resolve,reject)=>{
    let chunks=[], total=0;
    req.on('data', c=>{ total += c.length; if(total>limit){ reject(new Error('Body too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', ()=>resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function parseJsonBody(req) { return readBody(req).then(b=>b.length?JSON.parse(b.toString('utf8')):{}); }

// Minimal multipart/form-data parser for one video file + text fields.
async function parseMultipart(req, contentType) {
  const m = contentType.match(/boundary=(?:(?:"([^"]+)")|([^;]+))/i);
  if (!m) throw new Error('Missing multipart boundary');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const body = await readBody(req, MAX_UPLOAD + 5*1024*1024);
  const parts=[];
  let start=0;
  while(true){
    const i=body.indexOf(boundary,start);
    if(i<0) break;
    const j=body.indexOf(boundary,i+boundary.length);
    if(j<0) break;
    const part=body.slice(i+boundary.length,j);
    start=j;
    if(part.length<8) continue;
    let p=part;
    if(p.slice(0,2).equals(Buffer.from('\r\n'))) p=p.slice(2);
    if(p.slice(-2).equals(Buffer.from('\r\n'))) p=p.slice(0,-2);
    const sep=Buffer.from('\r\n\r\n');
    const hEnd=p.indexOf(sep);
    if(hEnd<0) continue;
    const headers=p.slice(0,hEnd).toString('utf8');
    const data=p.slice(hEnd+4);
    const nm=headers.match(/name="([^"]+)"/i);
    const fm=headers.match(/filename="([^"]*)"/i);
    const ct=headers.match(/content-type:\s*([^\r\n]+)/i);
    if(!nm) continue;
    parts.push({ name:nm[1], filename:fm?path.basename(fm[1]):'', contentType:ct?ct[1].trim():'application/octet-stream', data });
  }
  const file=parts.find(p=>p.filename);
  if(!file) throw new Error('No video file supplied');
  if(file.data.length>MAX_UPLOAD) throw new Error('Video is too large (500 MB max)');
  return { file, fields:Object.fromEntries(parts.filter(p=>!p.filename).map(p=>[p.name,p.data.toString('utf8')])) };
}

function serveStatic(req,res,urlPath){
  let rel = decodeURIComponent(urlPath === '/' ? '/Sora.html' : urlPath);
  if(rel.includes('..')) return bad(res,'Invalid path',403);
  let file = path.join(ROOT, rel);
  if(!fs.existsSync(file) || !fs.statSync(file).isFile()) return bad(res,'Not found',404);
  const ext=path.extname(file).toLowerCase();
  const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.jfif':'image/jpeg','.svg':'image/svg+xml'};
  res.writeHead(200, {'Content-Type':types[ext]||'application/octet-stream','Cache-Control':'no-cache'});
  fs.createReadStream(file).pipe(res);
}

function serveVideo(req,res,filename){
  const safe=path.basename(decodeURIComponent(filename));
  const file=path.join(UPLOAD_DIR,safe);
  if(!fs.existsSync(file)) return bad(res,'Video not found',404);
  const stat=fs.statSync(file), size=stat.size, range=req.headers.range;
  res.setHeader('Accept-Ranges','bytes'); res.setHeader('Content-Type','video/mp4'); res.setHeader('Cache-Control','public, max-age=31536000, immutable');
  if(!range){ res.writeHead(200,{'Content-Length':size}); return fs.createReadStream(file).pipe(res); }
  const match=range.match(/bytes=(\d*)-(\d*)/); if(!match) return bad(res,'Invalid range',416);
  const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]||0)-1);
  const end=match[2]?Number(match[2]):size-1;
  if(start<0||end>=size||start>end) return bad(res,'Invalid range',416);
  res.writeHead(206,{'Content-Length':end-start+1,'Content-Range':`bytes ${start}-${end}/${size}`});
  fs.createReadStream(file,{start,end}).pipe(res);
}

const server=http.createServer(async (req,res)=>{
  try {
    const u=new URL(req.url,`http://${req.headers.host||'localhost'}`);
    if(req.method==='OPTIONS'){res.writeHead(204,{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,PUT,DELETE,OPTIONS','Access-Control-Allow-Headers':'Content-Type'});return res.end();}
    if(u.pathname.startsWith('/media/')) return serveVideo(req,res,u.pathname.slice('/media/'.length));

    if(req.method==='GET' && u.pathname==='/api/posts'){
      const db=readDB(); const viewerId=u.searchParams.get('viewerId')||'';
      return json(res,200,{posts:db.entries.filter(e=>e.status==='post').sort((a,b)=>b.createdAt-a.createdAt).map(e=>publicEntry(e,viewerId))});
    }
    if(req.method==='GET' && u.pathname==='/api/entries'){
      const ownerId=u.searchParams.get('ownerId')||''; const viewerId=u.searchParams.get('viewerId')||ownerId; const db=readDB();
      return json(res,200,{entries:db.entries.filter(e=>e.ownerId===ownerId).sort((a,b)=>b.createdAt-a.createdAt).map(e=>publicEntry(e,viewerId))});
    }
    const draftMatch=u.pathname.match(/^\/api\/drafts\/([^/]+)$/);
    const publishMatch=u.pathname.match(/^\/api\/drafts\/([^/]+)\/publish$/);
    const postMatch=u.pathname.match(/^\/api\/posts\/([^/]+)$/);
    const likeMatch=u.pathname.match(/^\/api\/posts\/([^/]+)\/like$/);
    const commentMatch=u.pathname.match(/^\/api\/posts\/([^/]+)\/comments$/);

    if(req.method==='POST' && u.pathname==='/api/drafts'){
      const ct=req.headers['content-type']||''; if(!ct.includes('multipart/form-data')) return bad(res,'Use multipart/form-data');
      const {file,fields}=await parseMultipart(req,ct); const ownerId=String(fields.ownerId||''); if(!ownerId)return bad(res,'Missing ownerId');
      const id=crypto.randomUUID(); const filename=id+'.mp4'; fs.writeFileSync(path.join(UPLOAD_DIR,filename),file.data);
      const db=readDB(); const entry={id,status:'draft',ownerId,filename,description:String(fields.description||''),likes:0,comments:[],createdAt:Date.now()}; db.entries.push(entry); writeDB(db);
      return json(res,201,{entry:publicEntry(entry)});
    }
    if(req.method==='PUT' && draftMatch){
      const id=draftMatch[1]; const body=await parseJsonBody(req); const db=readDB(); const e=db.entries.find(x=>x.id===id); if(!e)return bad(res,'Draft not found',404); if(e.ownerId!==body.ownerId)return bad(res,'Not your draft',403);
      if(typeof body.description==='string')e.description=body.description; writeDB(db); return json(res,200,{entry:publicEntry(e)});
    }
    if(req.method==='DELETE' && draftMatch){
      const id=draftMatch[1]; const body=await parseJsonBody(req).catch(()=>({})); const db=readDB(); const idx=db.entries.findIndex(x=>x.id===id); if(idx<0)return bad(res,'Draft not found',404); const e=db.entries[idx]; if(e.ownerId!==body.ownerId)return bad(res,'Not your draft',403);
      db.entries.splice(idx,1); writeDB(db); try{fs.unlinkSync(path.join(UPLOAD_DIR,e.filename));}catch{} return noContent(res);
    }
    if(req.method==='POST' && publishMatch){
      const id=publishMatch[1]; const body=await parseJsonBody(req); const db=readDB(); const e=db.entries.find(x=>x.id===id); if(!e)return bad(res,'Draft not found',404); if(e.ownerId!==body.ownerId)return bad(res,'Not your draft',403); if(e.status!=='draft')return json(res,200,{entry:publicEntry(e)});
      e.status='post'; if(typeof body.description==='string')e.description=body.description; e.publishedAt=Date.now(); writeDB(db); return json(res,200,{entry:publicEntry(e)});
    }
    if(req.method==='POST' && likeMatch){
      const id=likeMatch[1]; const body=await parseJsonBody(req); const userId=String(body.userId||''); if(!userId)return bad(res,'Missing userId'); const db=readDB(); const e=db.entries.find(x=>x.id===id&&x.status==='post'); if(!e)return bad(res,'Post not found',404);
      e.likedBy=Array.isArray(e.likedBy)?e.likedBy:[]; const i=e.likedBy.indexOf(userId); if(i>=0){e.likedBy.splice(i,1);e.likes=Math.max(0,(e.likes||0)-1); } else {e.likedBy.push(userId);e.likes=(e.likes||0)+1;} writeDB(db); return json(res,200,{entry:publicEntry(e),liked:i<0});
    }
    if(req.method==='POST' && commentMatch){
      const id=commentMatch[1]; const body=await parseJsonBody(req); const text=String(body.text||'').trim(); const userId=String(body.userId||''); if(!text||!userId)return bad(res,'Missing comment'); const db=readDB(); const e=db.entries.find(x=>x.id===id&&x.status==='post'); if(!e)return bad(res,'Post not found',404);
      e.comments=Array.isArray(e.comments)?e.comments:[]; e.comments.push({text,userId,createdAt:Date.now()}); writeDB(db); return json(res,201,{entry:publicEntry(e)});
    }
    return serveStatic(req,res,u.pathname);
  } catch(err){ console.error(err); return json(res,500,{error:err.message||'Server error'}); }
});
server.listen(PORT,()=>console.log(`Sora shared site running at http://localhost:${PORT}`));
