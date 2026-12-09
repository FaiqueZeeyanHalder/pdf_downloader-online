const { generateId, sanitizeFilename, readJson } = require('../_utils');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(503).json({
      error: 'Vercel Blob is not configured. In your Vercel project, go to Storage -> Create Blob Store and redeploy.',
    });
  }

  const body = await readJson(req);
  const filename = sanitizeFilename(body.filename);
  const size = Number(body.size);

  if (!Number.isFinite(size) || size <= 0) {
    return res.status(400).json({ error: 'Invalid file size.' });
  }

  const id = generateId();
  return res.status(200).json({
    mode: 'vercel-blob',
    id,
    filename,
  });
};
