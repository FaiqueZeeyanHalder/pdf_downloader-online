const { put } = require('@vercel/blob');
const { isValidId, sanitizeFilename, readJson } = require('../_utils');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const body = await readJson(req);
  const id = body.id;
  const blobUrl = body.blobUrl;
  const filename = sanitizeFilename(body.filename);
  const size = Number(body.size);

  if (!isValidId(id) || typeof blobUrl !== 'string' || !blobUrl.startsWith('https://')) {
    return res.status(400).json({ error: 'Invalid completion payload.' });
  }

  const meta = {
    id,
    filename,
    size: Number.isFinite(size) ? size : 0,
    blobUrl,
    createdAt: new Date().toISOString(),
  };

  await put(`meta/${id}.json`, JSON.stringify(meta), {
    access: 'public',
    contentType: 'application/json',
    addRandomSuffix: false,
  });

  return res.status(200).json({ ok: true, id, filename, size: meta.size });
};
