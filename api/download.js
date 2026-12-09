const { list } = require('@vercel/blob');
const { isValidId } = require('./_utils');

module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const id = (req.query.id || '').trim().toUpperCase();
  if (!isValidId(id)) {
    return res.status(400).json({ error: 'Invalid file ID format.' });
  }

  const { blobs } = await list({ prefix: `meta/${id}.json`, limit: 1 });
  if (!blobs.length) {
    return res.status(404).json({ error: 'No PDF found for that ID.' });
  }

  const metaRes = await fetch(blobs[0].url);
  const meta = await metaRes.json();

  const downloadTarget = new URL(meta.blobUrl);
  downloadTarget.searchParams.set('download', '1');
  return res.redirect(302, downloadTarget.toString());
};
