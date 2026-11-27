// Accounts, passwords and login sessions for the Milton Eye Care Portal.
//
// - Accounts live in data/users.json (created on first start, never committed).
//   Passwords are stored only as salted scrypt hashes, never in plain text.
// - Every account starts with the default password and must change it on
//   first login.
// - Sessions are random tokens kept in memory (a restart logs everyone out).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');

// Starting password for new accounts (and for reset-password). Users are forced
// to replace it on first login. Override with the DEFAULT_PASSWORD variable.
const DEFAULT_PASSWORD = process.env.DEFAULT_PASSWORD || 'changeme';

const SESSION_HOURS = 12;
const SESSION_COOKIE = 'mec_session';

// The accounts that exist. Add a line to add an account; remove a line to
// remove one (it is deleted from data/users.json at the next start).
//
// evcNames: how eVisionCare's "Dr Name" column shows this doctor (it uses
// first names, e.g. "Dr. Keren"). A doctor only sees patients booked under
// one of these names. Patients whose doctor matches nobody are shown to
// every doctor, so no one gets lost.
const SEED_ACCOUNTS = [
  { username: 'kdelossantos', displayName: 'Dr. Delos Santos', role: 'doctor', evcNames: ['Dr. Keren'] },
  { username: 'ggrewal', displayName: 'Dr. Grewal', role: 'doctor', evcNames: ['Dr. Gurkamal'] },
  { username: 'akhan', displayName: 'Dr. Khan', role: 'doctor', evcNames: ['Dr. Alisa'] },
  { username: 'llesage', displayName: 'Dr. Lesage', role: 'doctor', evcNames: ['Dr. Lauren'] },
  { username: 'aohri', displayName: 'Dr. Ohri', role: 'doctor', evcNames: ['Dr. Anamika'] },
  { username: 'coop', displayName: 'Co-op (Imaging)', role: 'tech' },
  // firstName is what doctors see in the "opticians online" strip.
  { username: 'khiggs', displayName: 'Kennedy Higgs', firstName: 'Kennedy', role: 'optician' },
  { username: 'mamobi', displayName: 'Maureen Amobi', firstName: 'Maureen', role: 'optician' },
  { username: 'ctan', displayName: 'Charlotte Tan', firstName: 'Charlotte', role: 'optician' },
  { username: 'ssingh', displayName: 'Shelonda Singh', firstName: 'Shelonda', role: 'optician' },
];

// ---------------------------------------------------------------------------
// Password hashing (scrypt, built into Node)
// ---------------------------------------------------------------------------
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verifyPassword(password, stored) {
  const [scheme, N, r, p, saltB64, hashB64] = String(stored).split('$');
  if (scheme !== 'scrypt') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p) });
  return crypto.timingSafeEqual(actual, expected);
}

// A hash to compare against when the username doesn't exist, so a wrong
// username takes as long as a wrong password.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

// ---------------------------------------------------------------------------
// Account storage
// ---------------------------------------------------------------------------
/** @type {Map<string, {username:string, displayName:string, role:'doctor'|'tech', hash:string, mustChangePassword:boolean}>} */
let users = new Map();

function saveUsers() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${USERS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ users: [...users.values()] }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE); // atomic replace
}

function loadUsers() {
  if (fs.existsSync(USERS_FILE)) {
    const data = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
    users = new Map(data.users.map((u) => [u.username, u]));
  }
  // Remove accounts that are no longer listed, so old usernames can't log in.
  const listed = new Set(SEED_ACCOUNTS.map((a) => a.username));
  const removed = [...users.keys()].filter((name) => !listed.has(name));
  removed.forEach((name) => users.delete(name));

  // Create any listed accounts that don't exist yet; keep names/roles in sync.
  const created = [];
  for (const seed of SEED_ACCOUNTS) {
    const existing = users.get(seed.username);
    const { evcNames, firstName, ...account } = seed; // these are read from this file, not stored
    if (existing) {
      Object.assign(existing, { displayName: account.displayName, role: account.role });
      continue;
    }
    users.set(seed.username, { ...account, hash: hashPassword(DEFAULT_PASSWORD), mustChangePassword: true });
    created.push(seed.username);
  }
  saveUsers();
  return { created, removed };
}

// "Dr. Keren" / "keren" / "DR KEREN" all compare equal.
const normalizeDoctor = (name) => String(name || '').toLowerCase().replace(/^\s*dr\.?\s*/, '').replace(/[^a-z]/g, '');

/** The username of the doctor eVisionCare lists as `evcDoctor`, or null if none matches. */
function doctorFor(evcDoctor) {
  const wanted = normalizeDoctor(evcDoctor);
  if (!wanted) return null;
  const match = SEED_ACCOUNTS.find((a) => a.role === 'doctor' && (a.evcNames || []).some((n) => normalizeDoctor(n) === wanted));
  return match ? match.username : null;
}

function publicUser(u) {
  return { username: u.username, displayName: u.displayName, role: u.role, mustChangePassword: u.mustChangePassword };
}

function changePassword(username, current, next) {
  const user = users.get(username);
  if (!user || !verifyPassword(current, user.hash)) return 'Current password is incorrect.';
  // No rules on what the password looks like; it just can't be blank.
  if (typeof next !== 'string' || next.length === 0) return 'Enter a new password.';
  if (next.length > 200) return 'New password is too long.';
  user.hash = hashPassword(next);
  user.mustChangePassword = false;
  saveUsers();
  return null;
}

/** Used by scripts/reset-password.js: back to the default, must change on login. */
function resetPassword(username) {
  const user = users.get(username);
  if (!user) return false;
  user.hash = hashPassword(DEFAULT_PASSWORD);
  user.mustChangePassword = true;
  saveUsers();
  return true;
}

// ---------------------------------------------------------------------------
// Login attempts: after 5 failures, wait before trying again
// ---------------------------------------------------------------------------
const failures = new Map(); // key -> { count, until }
const MAX_FAILURES = 5;
const LOCK_MS = 60 * 1000;

function lockedFor(key) {
  const f = failures.get(key);
  return f && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 1000) : 0;
}

function recordFailure(key) {
  const f = failures.get(key) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= MAX_FAILURES) {
    f.until = Date.now() + LOCK_MS;
    f.count = 0;
  }
  failures.set(key, f);
}

/** Returns { user } on success or { error, status } on failure. */
function login(username, password, ip) {
  const name = String(username || '').trim().toLowerCase();
  const key = `${ip}|${name}`;
  const wait = lockedFor(key);
  if (wait) return { status: 429, error: `Too many attempts. Try again in ${wait} seconds.` };

  const user = users.get(name);
  const ok = verifyPassword(String(password || ''), user ? user.hash : DUMMY_HASH) && !!user;
  if (!ok) {
    recordFailure(key);
    return { status: 401, error: 'Incorrect username or password.' };
  }
  failures.delete(key);
  return { user };
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------
const sessions = new Map(); // token -> { username, expires }

function createSession(username) {
  const token = crypto.randomBytes(32).toString('base64url');
  sessions.set(token, { username, expires: Date.now() + SESSION_HOURS * 3600 * 1000 });
  return token;
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Returns { token, user } for the request's session, or null. */
function sessionFromRequest(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.expires < Date.now()) {
    sessions.delete(token);
    return null;
  }
  const user = users.get(s.username);
  if (!user) return null;
  return { token, user };
}

function userForToken(token) {
  const s = sessions.get(token);
  return s && s.expires >= Date.now() ? users.get(s.username) || null : null;
}

function endSession(token) {
  sessions.delete(token);
}

/** Logs a user out everywhere except (optionally) one session. Returns the ended tokens. */
function endUserSessions(username, keepToken) {
  const ended = [];
  for (const [token, s] of sessions) {
    if (s.username === username && token !== keepToken) {
      sessions.delete(token);
      ended.push(token);
    }
  }
  return ended;
}

function sessionCookie(token, secure) {
  const attrs = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict',
    `Max-Age=${SESSION_HOURS * 3600}`];
  if (secure) attrs.push('Secure');
  return attrs.join('; ');
}

function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

// Drop expired sessions and stale lockouts now and then.
setInterval(() => {
  const now = Date.now();
  for (const [t, s] of sessions) if (s.expires < now) sessions.delete(t);
  for (const [k, f] of failures) if (f.until < now && f.count === 0) failures.delete(k);
}, 10 * 60 * 1000).unref();

module.exports = {
  DEFAULT_PASSWORD, USERS_FILE,
  loadUsers, publicUser, changePassword, resetPassword, login,
  createSession, sessionFromRequest, endSession, userForToken, doctorFor, endUserSessions, sessionCookie, clearCookie,
  listUsernames: () => [...users.keys()],
  /** [{ username, displayName }] for every account with this role. */
  accountsWithRole: (role) => SEED_ACCOUNTS.filter((a) => a.role === role)
    .map(({ username, displayName, firstName }) => ({ username, displayName, firstName: firstName || displayName })),
};
