// Saves the day's patient list so it survives a crash or restart, until the
// next scheduled wipe (set by the owner).
//
// PHIPA: the file is encrypted (AES-256-GCM) with a random key kept in
// data/patients.key, both readable only by this account. At the wipe, or on
// start if a wipe was due while the server was off, the list is cleared and
// the file is replaced by an empty one. Nothing else about patients is
// written to disk.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const STORE_FILE = path.join(DATA_DIR, 'patients.enc');
const KEY_FILE = path.join(DATA_DIR, 'patients.key');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

const DEFAULT_WIPE_TIME = '23:00';
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function writeFileAtomic(file, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function loadKey() {
  try {
    const key = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
    if (key.length === 32) return key;
  } catch { /* first start */ }
  const key = crypto.randomBytes(32);
  writeFileAtomic(KEY_FILE, `${key.toString('base64')}\n`);
  return key;
}
const KEY = loadKey();

function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(obj), 'utf8'), cipher.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') });
}

function decrypt(text) {
  const box = JSON.parse(text);
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(box.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(box.tag, 'base64'));
  const plain = Buffer.concat([decipher.update(Buffer.from(box.data, 'base64')), decipher.final()]);
  return JSON.parse(plain.toString('utf8'));
}

// ---- Wipe schedule -------------------------------------------------------

/** The next time the clock reads HH:MM (local time), after `from`. */
function nextDaily(wipeTime, from = Date.now()) {
  const [h, m] = wipeTime.split(':').map(Number);
  const d = new Date(from);
  d.setHours(h, m, 0, 0);
  if (d.getTime() <= from) d.setDate(d.getDate() + 1);
  return d.getTime();
}

function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch { /* first start */ }
  const wipeTime = TIME_RE.test(s.wipeTime) ? s.wipeTime : DEFAULT_WIPE_TIME;
  const nextWipeAt = Number.isFinite(s.nextWipeAt) ? s.nextWipeAt : nextDaily(wipeTime);
  return { wipeTime, nextWipeAt };
}

function saveSettings(settings) {
  writeFileAtomic(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

// ---- Patient list --------------------------------------------------------

/** Returns the saved state, or null (nothing saved / unreadable). */
function load() {
  let text;
  try { text = fs.readFileSync(STORE_FILE, 'utf8'); } catch { return null; }
  try {
    return decrypt(text);
  } catch (err) {
    console.error('Saved patient list could not be read; starting with an empty list.', err.message);
    return null;
  }
}

function save(state) {
  writeFileAtomic(STORE_FILE, encrypt(state));
}

/** A one-way fingerprint of an eVisionCare row (so no names are kept after a wipe). */
const refHash = (ref) => crypto.createHash('sha256').update(String(ref)).digest('hex');

module.exports = { load, save, loadSettings, saveSettings, nextDaily, refHash, TIME_RE, STORE_FILE };
