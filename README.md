# PDF Drop

A simple web app with **Upload** and **Download** options to upload PDF files to a server, receive a unique ID, and download the PDF later using that ID.

Built to handle **large PDFs** (bypassing serverless request-body limits) across:
- **Node.js / VPS / Local** (`server.js` — streaming chunked uploads up to 2 GB by default)
- **Vercel** (`api/` + `vercel.json` — direct browser-to-Vercel-Blob uploads up to 2 GB)
- **Netlify** (`netlify/functions/api.mjs` + `netlify.toml` — 3.5 MB chunked upload/download via Netlify Blobs)

---

## 1. Run Locally (Node.js)

```bash
npm start
```

Open `http://localhost:3000`. Uploaded PDFs are stored in `./uploads/`.

---

## 2. Deploy to GitHub + Vercel

1. Push this folder to a **GitHub** repository.
2. Import the repository in **Vercel** (`vercel.com/new`).
3. In your Vercel project dashboard, go to **Storage -> Create Database -> Blob** and connect it to the project (this automatically sets `BLOB_READ_WRITE_TOKEN`).
4. Redeploy once so the environment variable takes effect.

---

## 3. Deploy to GitHub + Netlify

1. Push this folder to a **GitHub** repository (or drag-and-drop / `netlify deploy --prod`).
2. Import the repository in **Netlify** (`app.netlify.com`).
3. Netlify automatically detects `netlify.toml`, `public/`, and `netlify/functions/api.mjs` with **Netlify Blobs** enabled — no extra configuration required.

> Note: GitHub Pages only hosts static files and cannot run server-side storage; push your code to GitHub and connect it to Vercel or Netlify above.
