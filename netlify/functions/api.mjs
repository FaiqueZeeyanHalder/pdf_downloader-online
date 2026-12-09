import { getStore } from '@netlify/blobs';
import crypto from 'node:crypto';
import path from 'node:path';

const ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CHUNK_SIZE_BYTES = 3.5 * 1024 * 1024; // Safe under Netlify's 6 MB payload limit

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

function json(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export default async function handler(req) {
  const url = new URL(req.url);
  const route = url.pathname
    .replace(/^\/\.netlify\/functions\/api/, '')
    .replace(/^\/api/, '');

  const store = getStore('pdf-drop');

  try {
    if (req.method === 'POST' && route === '/upload/init') {
      const body = await req.json();
      const filename = sanitizeFilename(body.filename);
      const size = Number(body.size);
      if (!Number.isFinite(size) || size <= 0) {
        return json(400, { error: 'Invalid file size.' });
      }
      const id = generateId();
      return json(200, {
        mode: 'chunked',
        id,
        filename,
        chunkSize: CHUNK_SIZE_BYTES,
      });
    }

    if (req.method === 'POST' && route === '/upload/chunk') {
      const id = (url.searchParams.get('id') || '').trim().toUpperCase();
      const index = Number(url.searchParams.get('index'));
      if (!isValidId(id) || !Number.isInteger(index) || index < 0) {
        return json(400, { error: 'Invalid upload id or chunk index.' });
      }
      const buffer = await req.arrayBuffer();
      await store.set(`chunks/${id}/${index}`, buffer);
      return json(200, { ok: true, index, received: buffer.byteLength });
    }

    if (req.method === 'POST' && route === '/upload/complete') {
      const body = await req.json();
      const id = (body.id || '').trim().toUpperCase();
      const totalChunks = Number(body.totalChunks);
      const filename = sanitizeFilename(body.filename);
      const size = Number(body.size);

      if (!isValidId(id) || !Number.isInteger(totalChunks) || totalChunks <= 0) {
        return json(400, { error: 'Invalid completion payload.' });
      }

      const meta = {
        id,
        filename,
        size: Number.isFinite(size) ? size : 0,
        totalChunks,
        createdAt: new Date().toISOString(),
      };
      await store.setJSON(`meta/${id}.json`, meta);
      return json(200, { ok: true, ...meta });
    }

    if (req.method === 'GET' && route === '/info') {
      const id = (url.searchParams.get('id') || '').trim().toUpperCase();
      if (!isValidId(id)) {
        return json(400, { error: 'Invalid file ID format.' });
      }
      const meta = await store.get(`meta/${id}.json`, { type: 'json' });
      if (!meta) {
        return json(404, { error: 'No PDF found for that ID.' });
      }
      return json(200, {
        ...meta,
        downloadMode: 'chunked',
      });
    }

    if (req.method === 'GET' && route === '/download') {
      const id = (url.searchParams.get('id') || '').trim().toUpperCase();
      const chunkIndex = Number(url.searchParams.get('chunk'));
      if (!isValidId(id) || !Number.isInteger(chunkIndex) || chunkIndex < 0) {
        return json(400, { error: 'Invalid id or chunk index.' });
      }
      const chunk = await store.get(`chunks/${id}/${chunkIndex}`, { type: 'arrayBuffer' });
      if (!chunk) {
        return json(404, { error: 'Chunk not found.' });
      }
      return new Response(chunk, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Cache-Control': 'no-store',
        },
      });
    }

    return json(404, { error: 'Not found.' });
  } catch (err) {
    return json(500, { error: err.message || 'Internal server error.' });
  }
}
