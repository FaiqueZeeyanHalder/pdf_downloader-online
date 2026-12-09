const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const MAX_FILE_SIZE_BYTES = Number(process.env.MAX_FILE_SIZE_BYTES) || 2 * 1024 * 1024 * 1024; // 2 GB default
const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MB chunks

const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const TMP_DIR = path.join(UPLOADS_DIR, '.tmp');

const ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function generateId(length = 8) {
  const bytes = crypto.randomBytes(length);
  let id = '';
  for (let i = 0; i < length; i++) {
    id += ID_ALPHABET[bytes[i] % ID_ALPHABET.length];
  }
  return id;
}

function isValidId(id) {
  return typeof id === 'string' && /^[A-Z0-9]{6,16}$/.test(id);
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'document.pdf')).replace(/[^\w.\- ()]/g, '_');
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, limitBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limitBytes) {
      throw Object.assign(new Error('Request body too large'), { status: 413 });
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

async function ensureDirs() {
  await fsp.mkdir(TMP_DIR, { recursive: true });
}

async function handleInit(req, res) {
  const body = await readJsonBody(req);
  const filename = sanitizeFilename(body.filename);
  const size = Number(body.size);

  if (!Number.isFinite(size) || size <= 0) {
    return sendJson(res, 400, { error: 'Invalid file size.' });
  }
  if (size > MAX_FILE_SIZE_BYTES) {
    return sendJson(res, 413, {
      error: `File exceeds maximum allowed size of ${Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB.`,
    });
  }

  let id = generateId();
  while (fs.existsSync(path.join(UPLOADS_DIR, `${id}.json`))) {
    id = generateId();
  }

  await fsp.mkdir(path.join(TMP_DIR, id), { recursive: true });
  return sendJson(res, 200, {
    mode: 'chunked',
    id,
    filename,
    chunkSize: CHUNK_SIZE_BYTES,
    maxFileSize: MAX_FILE_SIZE_BYTES,
  });
}

async function handleChunk(req, res, url) {
  const id = url.searchParams.get('id');
  const index = Number(url.searchParams.get('index'));

  if (!isValidId(id) || !Number.isInteger(index) || index < 0) {
    return sendJson(res, 400, { error: 'Invalid upload id or chunk index.' });
  }

  const sessionDir = path.join(TMP_DIR, id);
  if (!fs.existsSync(sessionDir)) {
    return sendJson(res, 404, { error: 'Upload session not found.' });
  }

  const chunkPath = path.join(sessionDir, `chunk_${index}`);
  let received = 0;

  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(chunkPath);
    req.on('data', (buf) => {
      received += buf.length;
      if (received > CHUNK_SIZE_BYTES + 1024 * 1024) {
        req.destroy(Object.assign(new Error('Chunk too large'), { status: 413 }));
      }
    });
    req.on('error', reject);
    out.on('error', reject);
    out.on('finish', resolve);
    req.pipe(out);
  });

  return sendJson(res, 200, { ok: true, index, received });
}

async function handleComplete(req, res) {
  const body = await readJsonBody(req);
  const id = body.id;
  const totalChunks = Number(body.totalChunks);
  const filename = sanitizeFilename(body.filename);

  if (!isValidId(id) || !Number.isInteger(totalChunks) || totalChunks <= 0) {
    return sendJson(res, 400, { error: 'Invalid completion payload.' });
  }

  const sessionDir = path.join(TMP_DIR, id);
  if (!fs.existsSync(sessionDir)) {
    return sendJson(res, 404, { error: 'Upload session not found.' });
  }

  const finalPdfPath = path.join(UPLOADS_DIR, `${id}.pdf`);
  const out = fs.createWriteStream(finalPdfPath);
  let totalSize = 0;

  try {
    for (let i = 0; i < totalChunks; i++) {
      const chunkPath = path.join(sessionDir, `chunk_${i}`);
      if (!fs.existsSync(chunkPath)) {
        throw Object.assign(new Error(`Missing chunk ${i}`), { status: 400 });
      }
      const stat = await fsp.stat(chunkPath);
      totalSize += stat.size;

      await new Promise((resolve, reject) => {
        const inp = fs.createReadStream(chunkPath);
        inp.on('error', reject);
        inp.on('end', resolve);
        inp.pipe(out, { end: false });
      });
    }
    await new Promise((resolve, reject) => {
      out.on('error', reject);
      out.on('finish', resolve);
      out.end();
    });
  } catch (err) {
    out.destroy();
    await fsp.rm(finalPdfPath, { force: true });
    throw err;
  }

  const meta = {
    id,
    filename,
    size: totalSize,
    createdAt: new Date().toISOString(),
  };
  await fsp.writeFile(path.join(UPLOADS_DIR, `${id}.json`), JSON.stringify(meta, null, 2));
  await fsp.rm(sessionDir, { recursive: true, force: true });

  return sendJson(res, 200, { ok: true, ...meta });
}

async function handleInfo(req, res, url) {
  const id = (url.searchParams.get('id') || '').trim().toUpperCase();
  if (!isValidId(id)) {
    return sendJson(res, 400, { error: 'Invalid file ID format.' });
  }

  const metaPath = path.join(UPLOADS_DIR, `${id}.json`);
  if (!fs.existsSync(metaPath)) {
    return sendJson(res, 404, { error: 'No PDF found for that ID.' });
  }

  const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
  return sendJson(res, 200, {
    ...meta,
    downloadMode: 'direct',
    downloadUrl: `/api/download?id=${encodeURIComponent(id)}`,
  });
}

async function handleDownload(req, res, url) {
  const id = (url.searchParams.get('id') || '').trim().toUpperCase();
  if (!isValidId(id)) {
    return sendJson(res, 400, { error: 'Invalid file ID format.' });
  }

  const metaPath = path.join(UPLOADS_DIR, `${id}.json`);
  const pdfPath = path.join(UPLOADS_DIR, `${id}.pdf`);
  if (!fs.existsSync(metaPath) || !fs.existsSync(pdfPath)) {
    return sendJson(res, 404, { error: 'No PDF found for that ID.' });
  }

  const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
  const stat = await fsp.stat(pdfPath);
  const encodedName = encodeURIComponent(meta.filename);

  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Length': stat.size,
    'Content-Disposition': `attachment; filename="${meta.filename}"; filename*=UTF-8''${encodedName}`,
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(pdfPath).pipe(res);
}

async function serveStatic(req, res, url) {
  const reqPath = url.pathname === '/' ? '/index.html' : url.pathname;
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(PUBLIC_DIR, safePath);

  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  }

  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stat = await fsp.stat(fullPath);

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
  });
  fs.createReadStream(fullPath).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'POST' && url.pathname === '/api/upload/init') {
      return await handleInit(req, res);
    }
    if (req.method === 'POST' && url.pathname === '/api/upload/chunk') {
      return await handleChunk(req, res, url);
    }
    if (req.method === 'POST' && url.pathname === '/api/upload/complete') {
      return await handleComplete(req, res);
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      return await handleInfo(req, res, url);
    }
    if (req.method === 'GET' && url.pathname === '/api/download') {
      return await handleDownload(req, res, url);
    }
    if (req.method === 'GET') {
      return await serveStatic(req, res, url);
    }

    sendJson(res, 405, { error: 'Method not allowed.' });
  } catch (err) {
    console.error(err);
    sendJson(res, err.status || 500, { error: err.message || 'Internal server error.' });
  }
});

ensureDirs().then(() => {
  server.listen(PORT, () => {
    console.log(`PDF Drop server running at http://localhost:${PORT}`);
    console.log(`Max upload size: ${Math.round(MAX_FILE_SIZE_BYTES / (1024 * 1024))} MB`);
  });
});
