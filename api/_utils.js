const crypto = require('node:crypto');
const path = require('node:path');

const ID_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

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

async function readJson(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

module.exports = { generateId, isValidId, sanitizeFilename, readJson };
