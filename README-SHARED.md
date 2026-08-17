# Sora shared-post prototype

This version uses a small Node server so posted videos are public to everyone who visits the same site.

## Run

1. Put `server.js`, `package.json`, `profile.html`, and `Sora.html` in the same folder.
2. Install Node.js 18+.
3. In that folder run:

   `npm start`

4. Open `http://localhost:3000/`.

For other people to see the same posts, deploy this folder/server to a public host (or your own VPS). They must use that public URL, not `file://` copies of the HTML files.

## Behavior

- Drafts are associated with a browser/user ID and are not listed in the public feed.
- Pressing Post changes the draft to a public post on the server.
- `Sora.html` reads public posts from `/api/posts`.
- Videos are stored under `shared-data/videos`.
- Metadata is stored in `shared-data/posts.json`.
- Likes and comments are written to the shared server.

This is a prototype: the browser-generated user ID is not secure authentication. For a real multi-user site, add accounts/authentication and authorization before production use.
