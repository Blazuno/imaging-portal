// Electronic audit log (PHIPA s.10.1, as planned in the proposal).
//
// Records who did what and when, without storing patient names:
//   - patients are identified only by the portal's random ID for that visit
//   - what imaging was requested (test types, times, destination)
//   - which user (custodian/agent) made the change, and from which computer
//   - logins, failed logins, logouts and password changes
//
// Files: data/audit/audit-YYYY-MM.log, one JSON entry per line, append-only.
// Each entry includes a hash of the previous one, so any edit or deletion
// breaks the chain and is caught by `npm run verify-audit`.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const AUDIT_DIR = path.join(__dirname, 'data', 'audit');
const GENESIS = '0'.repeat(64);

function monthFile(date = new Date()) {
  const m = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  return path.join(AUDIT_DIR, `audit-${m}.log`);
}

function listFiles() {
  if (!fs.existsSync(AUDIT_DIR)) return [];
  return fs.readdirSync(AUDIT_DIR).filter((f) => /^audit-\d{4}-\d{2}\.log$/.test(f)).sort()
    .map((f) => path.join(AUDIT_DIR, f));
}

function hashEntry(prev, entry) {
  return crypto.createHash('sha256').update(prev + JSON.stringify(entry)).digest('hex');
}

/**
 * The hash of the most recent entry, read from the end of the newest file.
 * Read fresh every time, so the chain stays intact even when another program
 * (e.g. reset-password) writes while the server is running.
 */
function lastHash() {
  const files = listFiles();
  for (let i = files.length - 1; i >= 0; i--) {
    const size = fs.statSync(files[i]).size;
    if (!size) continue;
    const fd = fs.openSync(files[i], 'r');
    try {
      const len = Math.min(size, 8192);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').trim().split('\n');
      return JSON.parse(lines[lines.length - 1]).hash;
    } finally {
      fs.closeSync(fd);
    }
  }
  return GENESIS;
}

/**
 * Adds an entry.
 * @param {string} action   e.g. 'login', 'imaging.requested', 'imaging.completed'
 * @param {object} fields   { user, ip, patient, details }
 */
function log(action, { user = null, ip = null, patient = null, details = null } = {}) {
  fs.mkdirSync(AUDIT_DIR, { recursive: true, mode: 0o700 });
  const entry = { time: new Date().toISOString(), action, user, ip, patient, details };
  const hash = hashEntry(lastHash(), entry);
  fs.appendFileSync(monthFile(), `${JSON.stringify({ ...entry, hash })}\n`, { mode: 0o600 });
}

/** Checks the whole chain. Returns { ok, entries, problem }. */
function verify() {
  let prev = GENESIS;
  let entries = 0;
  for (const file of listFiles()) {
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      let record;
      try {
        record = JSON.parse(lines[i]);
      } catch {
        return { ok: false, entries, problem: `${path.basename(file)} line ${i + 1}: not valid JSON` };
      }
      const { hash, ...entry } = record;
      if (hashEntry(prev, entry) !== hash) {
        return { ok: false, entries, problem: `${path.basename(file)} line ${i + 1}: entry was changed, or an entry before it was removed` };
      }
      prev = hash;
      entries += 1;
    }
  }
  return { ok: true, entries, problem: null };
}

module.exports = { log, verify, AUDIT_DIR };
