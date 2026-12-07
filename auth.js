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

// Flags an account can have (an account can have several):
//   doctor    request imaging / optical / checkout for their patients
//   tech      imaging room (co-op)
//   optician  optical queue
//   checkout  checkout / retail queue
//   owner     owner page: products, samples and accounts
const ROLES = ['doctor', 'tech', 'optician', 'checkout', 'owner'];

// The STARTING accounts. They are only used to create data/users.json the
// first time (and to upgrade an older file once). After that, accounts are
// managed by the owner on the Owner page, not here.
//
// evcNames: how eVisionCare's "Dr Name" column shows this doctor (it uses
// first names, e.g. "Dr. Keren"). A doctor only sees patients booked under
// one of these names. Patients whose doctor matches nobody are shown to
// every doctor, so no one gets lost.
const SEED_ACCOUNTS = [
  { username: 'kdelossantos', displayName: 'Dr. Delos Santos', firstName: 'Keren', roles: ['doctor'], evcNames: ['Dr. Keren'] },
  { username: 'ggrewal', displayName: 'Dr. Grewal', firstName: 'Gurkamal', roles: ['doctor'], evcNames: ['Dr. Gurkamal'] },
  { username: 'akhan', displayName: 'Dr. Khan', firstName: 'Alisa', roles: ['doctor', 'owner'], evcNames: ['Dr. Alisa'] },
  { username: 'llesage', displayName: 'Dr. Lesage', firstName: 'Lauren', roles: ['doctor'], evcNames: ['Dr. Lauren'] },
  { username: 'aohri', displayName: 'Dr. Ohri', firstName: 'Anamika', roles: ['doctor'], evcNames: ['Dr. Anamika'] },
  { username: 'coop', displayName: 'Co-op (Imaging)', firstName: 'Co-op', roles: ['tech'] },
  // One shared account for the optical computer(s). Who is working, and who
  // starts each patient, is picked from the optician names (Owner page).
  { username: 'optician', displayName: 'Optical', firstName: 'Optical', roles: ['optician'] },
  { username: 'skhan', displayName: 'Seher Khan', firstName: 'Seher', roles: ['checkout'] },
  { username: 'ssingh', displayName: 'Shelonda Singh', firstName: 'Shelonda', roles: ['optician', 'checkout'] },
];
// 2 = flags (roles[]), firstName and evcNames stored in the file
// 3 = one shared optician account (replaces the individual ones below)
// 4 = Shelonda Singh (ssingh) has her own account again: Optician + Checkout
const USERS_VERSION = 4;
const OLD_OPTICIAN_ACCOUNTS = ['khiggs', 'mamobi', 'ctan'];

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
/**
 * @type {Map<string, {username:string, displayName:string, firstName:string, roles:string[],
 *   evcNames:string[], hash:string, mustChangePassword:boolean}>}
 */
let users = new Map();

function saveUsers() {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${USERS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: USERS_VERSION, users: [...users.values()] }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE); // atomic replace
}

const newAccount = (seed) => ({
  username: seed.username,
  displayName: seed.displayName,
  firstName: seed.firstName || seed.displayName,
  roles: [...seed.roles],
  evcNames: [...(seed.evcNames || [])],
  hash: hashPassword(DEFAULT_PASSWORD),
  mustChangePassword: true,
});

/**
 * Loads data/users.json. First start: creates the starting accounts.
 * Older file (one role each, names in code): upgraded once to the current
 * format, keeping everyone's password. After that the file is the only
 * source of truth (managed on the Owner page).
 */
// Flag names people might type when editing users.json by hand.
const ROLE_ALIASES = {
  doctor: 'doctor', dr: 'doctor', doctors: 'doctor',
  tech: 'tech', technician: 'tech', imaging: 'tech', coop: 'tech', 'co-op': 'tech',
  optician: 'optician', opticians: 'optician', optical: 'optician', dispensary: 'optician',
  checkout: 'checkout', retail: 'checkout', desk: 'checkout',
  owner: 'owner', admin: 'owner',
};

/**
 * Makes an account from users.json usable, fixing what a hand edit can get
 * wrong. Returns [account or null, list of fixes].
 */
function repairAccount(raw) {
  const fixes = [];
  if (!raw || typeof raw !== 'object') return [null, ['not an account entry (skipped)']];
  const u = { ...raw };
  const username = String(u.username || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(username)) return [null, [`username "${u.username}" isn't valid (skipped)`]];
  if (username !== u.username) fixes.push(`username written as "${u.username}"`);
  u.username = username;
  // Flags: a list like ["optician", "checkout"]. Also accepts "optician, checkout" or "role".
  let roles = u.roles !== undefined ? u.roles : u.role;
  if (!Array.isArray(roles)) {
    if (roles !== undefined) fixes.push(`flags written as ${JSON.stringify(roles)} instead of a list`);
    roles = typeof roles === 'string' ? roles.split(/[\s,+&/]+/) : [];
  }
  const clean = [...new Set(roles.map((r) => ROLE_ALIASES[String(r).trim().toLowerCase()]).filter(Boolean))];
  const unknown = roles.filter((r) => String(r).trim() && !ROLE_ALIASES[String(r).trim().toLowerCase()]);
  if (unknown.length) fixes.push(`unknown flag(s) ignored: ${unknown.join(', ')}`);
  if (clean.length !== roles.length && !unknown.length && Array.isArray(u.roles)) fixes.push('flags tidied');
  u.roles = ROLES.filter((r) => clean.includes(r)); // standard order
  delete u.role;
  if (!u.roles.length) fixes.push('no flags (the account can log in but has no pages)');
  // Names
  if (!u.displayName) { u.displayName = u.firstName || username; fixes.push('no "displayName"'); }
  if (!u.firstName) u.firstName = String(u.displayName).replace(/^dr\.?\s*/i, '').split(' ')[0];
  if (!Array.isArray(u.evcNames)) u.evcNames = u.evcNames ? [String(u.evcNames)] : [];
  // Password: only a scrypt hash is stored. A typed "password" is hashed;
  // anything else gets the default password, to be changed at first login.
  const hashOk = typeof u.hash === 'string' && u.hash.startsWith('scrypt$') && u.hash.split('$').length === 6;
  if (typeof u.password === 'string' && u.password) {
    u.hash = hashPassword(u.password);
    u.mustChangePassword = u.mustChangePassword !== false;
    fixes.push('plain-text "password" replaced by a hash');
  } else if (!hashOk) {
    u.hash = hashPassword(DEFAULT_PASSWORD);
    u.mustChangePassword = true;
    fixes.push(`no valid password hash: password set to "${DEFAULT_PASSWORD}"`);
  }
  delete u.password;
  if (typeof u.mustChangePassword !== 'boolean') u.mustChangePassword = !hashOk;
  if (u.alerts && (typeof u.alerts !== 'object' || Array.isArray(u.alerts))) delete u.alerts;
  if (u.color && !/^#[0-9a-f]{6}$/i.test(u.color)) delete u.color;
  if (u.theme && !(typeof u.theme === 'object' && ['navy', 'blue', 'sky'].every((k) => /^#[0-9a-f]{6}$/i.test(u.theme[k])))) delete u.theme;
  return [u, fixes];
}

/** Reads data/users.json; a file that isn't valid JSON stops the start with a clear message. */
function readUsersFile() {
  if (!fs.existsSync(USERS_FILE)) return null;
  const text = fs.readFileSync(USERS_FILE, 'utf8');
  try {
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.users)) throw new Error('it has no "users": [ ... ] list');
    return data;
  } catch (err) {
    const pos = /position (\d+)/.exec(err.message);
    const line = pos ? text.slice(0, Number(pos[1])).split('\n').length : null;
    const e = new Error(`data/users.json can't be read${line ? ` (around line ${line})` : ''}: ${err.message}\n`
      + '  Fix the file (a missing comma or quote is the usual cause; https://jsonlint.com can point to it),\n'
      + '  or restore your backup of it, then start the portal again. Nothing has been changed.');
    e.usersFile = true;
    throw e;
  }
}

function loadUsers() {
  const created = [];
  const removed = [];
  const repaired = {};
  const data = readUsersFile();
  users = new Map();
  for (const raw of data ? data.users : []) {
    const [u, fixes] = repairAccount(raw);
    if (fixes.length) repaired[u ? u.username : String(raw && raw.username)] = fixes;
    if (!u) continue;
    if (users.has(u.username)) (repaired[u.username] = repaired[u.username] || []).push('listed twice (the last entry is used)');
    users.set(u.username, u);
  }

  const version = data ? data.version || 1 : 0;
  if (version === 2) {
    // 2 -> 3: one shared optician account instead of one per optician.
    // Only the optician flag goes; anyone who also has another flag keeps their account.
    for (const name of OLD_OPTICIAN_ACCOUNTS) {
      const u = users.get(name);
      if (!u) continue;
      u.roles = (u.roles || []).filter((r) => r !== 'optician');
      if (!u.roles.length) { users.delete(name); removed.push(name); }
    }
    if (!users.has('optician')) {
      users.set('optician', newAccount(SEED_ACCOUNTS.find((a) => a.username === 'optician')));
      created.push('optician');
    }
  }
  if (version === 2 || version === 3) {
    // 3 -> 4: ssingh back, with the Optician and Checkout flags (password kept if she still has an account).
    const seed = SEED_ACCOUNTS.find((a) => a.username === 'ssingh');
    const u = users.get('ssingh');
    if (u) {
      u.roles = ROLES.filter((r) => u.roles.includes(r) || seed.roles.includes(r));
    } else {
      users.set('ssingh', newAccount(seed));
      created.push('ssingh');
    }
  }
  if (version < 2) {
    // Upgrade from version 1 (or first start): match the starting list, keep passwords.
    const listed = new Set(SEED_ACCOUNTS.map((a) => a.username));
    for (const name of [...users.keys()]) {
      if (!listed.has(name)) { users.delete(name); removed.push(name); }
    }
    for (const seed of SEED_ACCOUNTS) {
      const existing = users.get(seed.username);
      if (existing) {
        const { hash, mustChangePassword } = existing;
        users.set(seed.username, { ...newAccount(seed), hash, mustChangePassword });
      } else {
        users.set(seed.username, newAccount(seed));
        created.push(seed.username);
      }
    }
  }
  saveUsers();
  return { created, removed, repaired };
}

const hasRole = (u, role) => !!u && Array.isArray(u.roles) && u.roles.includes(role);

// "Dr. Keren" / "keren" / "DR KEREN" all compare equal.
const normalizeDoctor = (name) => String(name || '').toLowerCase().replace(/^\s*dr\.?\s*/, '').replace(/[^a-z]/g, '');

/** The username of the doctor eVisionCare lists as `evcDoctor`, or null if none matches. */
function doctorFor(evcDoctor) {
  const wanted = normalizeDoctor(evcDoctor);
  if (!wanted) return null;
  const match = [...users.values()].find((u) => hasRole(u, 'doctor') && (u.evcNames || []).some((n) => normalizeDoctor(n) === wanted));
  return match ? match.username : null;
}

// Which page each flag opens; an account's home is the first one it has.
const PAGES = [['doctor', '/'], ['tech', '/tech'], ['optician', '/optical'], ['checkout', '/checkout'], ['owner', '/admin']];
const pagesFor = (u) => PAGES.filter(([r]) => hasRole(u, r) || (r !== 'owner' && hasRole(u, 'doctor'))).map(([, p]) => p);
const homeFor = (u) => (PAGES.find(([r]) => hasRole(u, r)) || [null, '/settings'])[1];

function publicUser(u) {
  return {
    username: u.username, displayName: u.displayName, firstName: u.firstName, roles: u.roles,
    home: homeFor(u), mustChangePassword: u.mustChangePassword,
    alerts: { ...(u.alerts || {}) },
    theme: u.theme || null,
    color: u.color || null,
  };
}

// Look and feel, saved with the account (applies on any computer):
// theme: { navy, blue, sky } = main / accent / highlight colours, or null for
// the Milton Eye Care default; color: a doctor's colour on queue cards.
const HEX = /^#[0-9a-f]{6}$/i;
function setLook(username, { theme, color } = {}) {
  const u = users.get(username);
  if (!u) return null;
  if (theme !== undefined) {
    if (theme === null) delete u.theme;
    else if (theme && ['navy', 'blue', 'sky'].every((k) => HEX.test(theme[k]))) {
      u.theme = { navy: theme.navy.toLowerCase(), blue: theme.blue.toLowerCase(), sky: theme.sky.toLowerCase() };
    } else return { error: 'Choose three colours.' };
  }
  if (color !== undefined) {
    if (color === null) delete u.color;
    else if (HEX.test(color)) u.color = color.toLowerCase();
    else return { error: 'Choose a colour.' };
  }
  saveUsers();
  return { user: publicUser(u) };
}

// Which queues alert this person (notification + chime): { order, optical,
// checkout } -> true / false. Missing = the default: on for the queues of
// their own job, off for any other queue they can see. Saved with the
// account, so it follows them to any computer.
const ALERT_KINDS = ['order', 'optical', 'checkout'];
function setAlerts(username, changes) {
  const u = users.get(username);
  if (!u) return null;
  const next = { ...(u.alerts || {}) };
  for (const k of ALERT_KINDS) {
    if (typeof changes[k] === 'boolean') next[k] = changes[k];
    else if (changes[k] === null) delete next[k]; // back to the default
  }
  u.alerts = next;
  saveUsers();
  return publicUser(u);
}

// ---------------------------------------------------------------------------
// Owner: manage accounts
// ---------------------------------------------------------------------------
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);

/** What the owner sees for each account (never the password hash). */
function listAccounts() {
  return [...users.values()].map((u) => ({
    username: u.username, displayName: u.displayName, firstName: u.firstName, roles: u.roles,
    evcNames: u.evcNames || [], mustChangePassword: u.mustChangePassword,
  })).sort((a, b) => a.username.localeCompare(b.username));
}

const ownerCount = (except) => [...users.values()].filter((u) => u.username !== except && hasRole(u, 'owner')).length;

/**
 * Creates or updates an account. `original` = current username (null to create).
 * Returns { error } or { account, renamedFrom }.
 */
function saveAccount(original, input, actingUsername) {
  const username = clean(input.username, 32).toLowerCase();
  const displayName = clean(input.displayName, 60);
  const firstName = clean(input.firstName, 40);
  const roles = ROLES.filter((r) => Array.isArray(input.roles) && input.roles.includes(r));
  const evcNames = (Array.isArray(input.evcNames) ? input.evcNames : String(input.evcNames || '').split(','))
    .map((n) => clean(n, 40)).filter(Boolean).slice(0, 5);
  const password = typeof input.password === 'string' ? input.password : '';

  if (!USERNAME_RE.test(username)) return { error: 'Username: 2–32 lowercase letters, numbers, dots, dashes or underscores.' };
  if (!firstName) return { error: 'Enter a first name.' };
  if (!displayName) return { error: 'Enter the name shown on requests (e.g. "Dr. Khan").' };
  if (!roles.length) return { error: 'Tick at least one flag.' };
  if (password.length > 200) return { error: 'Password is too long.' };

  const existing = original ? users.get(original) : null;
  if (original && !existing) return { error: 'That account no longer exists.' };
  if (username !== original && users.has(username)) return { error: `The username "${username}" is already taken.` };
  if (!existing && !password) return { error: 'Set a starting password for the new account.' };
  if (existing && hasRole(existing, 'owner') && !roles.includes('owner') && ownerCount(original) === 0) {
    return { error: 'At least one account must keep the Owner flag.' };
  }
  if (original === actingUsername && !roles.includes('owner')) {
    return { error: 'You can\'t remove your own Owner flag (ask another owner).' };
  }

  const account = existing || { hash: null, mustChangePassword: true };
  Object.assign(account, { username, displayName, firstName, roles, evcNames: roles.includes('doctor') ? evcNames : [] });
  if (password) {
    account.hash = hashPassword(password);
    account.mustChangePassword = input.mustChangePassword !== false;
  }
  if (existing && username !== original) {
    users.delete(original);
    for (const s of sessions.values()) if (s.username === original) s.username = username;
  }
  users.set(username, account);
  saveUsers();
  return { account, renamedFrom: existing && username !== original ? original : null };
}

function removeAccount(username, actingUsername) {
  const u = users.get(username);
  if (!u) return 'That account no longer exists.';
  if (username === actingUsername) return 'You can\'t remove your own account.';
  if (hasRole(u, 'owner') && ownerCount(username) === 0) return 'At least one account must keep the Owner flag.';
  users.delete(username);
  endUserSessions(username);
  saveUsers();
  return null;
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
  loadUsers, publicUser, setAlerts, setLook, changePassword, resetPassword, login,
  createSession, sessionFromRequest, endSession, userForToken, doctorFor, endUserSessions, sessionCookie, clearCookie,
  listUsernames: () => [...users.keys()],
  /** [{ username, displayName }] for every account with this role. */
  accountsWithRole: (role) => [...users.values()].filter((u) => hasRole(u, role))
    .map(({ username, displayName, firstName, color }) => ({ username, displayName, firstName: firstName || displayName, color: color || null })),
  ROLES, hasRole, pagesFor, homeFor, listAccounts, saveAccount, removeAccount,
};
