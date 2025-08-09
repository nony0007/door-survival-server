
# Door Survival — Server

Node.js + Socket.io real-time server.

## Run locally
```bash
cd server
npm install
npm start
```
Runs on http://localhost:3000

## Deploy (Render)
1) Push `server/` files to a GitHub repo (as the repo root).
2) On Render: New → Web Service → connect repo.
   - Build: `npm install`
   - Start: `node index.js`
3) Copy the live URL and paste it into `client/config.js` as `SERVER_URL`.
