// MEC Imaging Portal - local web server
// Plain Node.js (no external dependencies). Serves the static site from /public,
// exposes a small JSON API, and pushes live updates to every open browser via
// Server-Sent Events (SSE).
//
// PHIPA note: all patient data lives in memory only. Nothing is written to disk,
// and a patient is discarded as soon as their imaging is marked complete.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HOST = process.env.HOST || 'localhost';
const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY_BYTES = 64 * 1024;

// Shared secret the EVisionCare extension must send in the X-Extension-Token
// header. Set EXTENSION_TOKEN to keep it stable across restarts; otherwise a
// random one is generated at startup and printed to the console.
const EXTENSION_TOKEN = process.env.EXTENSION_TOKEN || crypto.randomBytes(16).toString('hex');

// ---------------------------------------------------------------------------
// Imaging catalogue (the single source of truth for what can be ordered)
// ---------------------------------------------------------------------------
const CATALOGUE = require('./public/js/catalogue.js');

const DESTINATIONS = ['waiting-room', 'see-after', 'checkout'];
const STATUSES = ['queued', 'in-progress'];

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------
/**
 * Patients come from the EVisionCare extension (see syncFromExtension).
 * @type {Map<string, {id:string, ref:string, name:string, caseStatus:string,
 *   addedAt:number, order:object|null, completedAt:number|null}>}
 */
const patients = new Map();

// Queue order: every request gets an increasing position; reordering swaps them.
let nextPosition = 1;

function newId() {
  return crypto.randomBytes(8).toString('hex');
}

function snapshot() {
  // `ref` is the extension's identifier and is not needed by the browser.
  return { patients: [...patients.values()].map(({ ref, ...p }) => p) };
}

/**
 * Applies a full patient list sent by the extension.
 * - New patients are added, existing ones get their name/case status refreshed.
 * - Patients no longer in the list are dropped, unless they still have an
 *   imaging request waiting or in progress (they stay until it is completed).
 * Returns true if anything changed.
 */
function syncFromExtension(list) {
  if (!Array.isArray(list)) throw Object.assign(new Error('Expected { patients: [...] }.'), { status: 400 });
  if (list.length > 500) throw Object.assign(new Error('Too many patients.'), { status: 413 });

  const byRef = new Map([...patients.values()].map((p) => [p.ref, p]));
  const seen = new Set();
  let changed = false;

  for (const raw of list) {
    const name = cleanText(raw && raw.name, 40);
    if (!name) continue;
    const ref = cleanText(raw.ref, 100) || `name:${name.toLowerCase()}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const caseStatus = cleanText(raw.caseStatus, 40);

    const existing = byRef.get(ref);
    if (existing) {
      if (existing.name !== name || existing.caseStatus !== caseStatus) {
        existing.name = name;
        existing.caseStatus = caseStatus;
        changed = true;
      }
    } else {
      const patient = {
        id: newId(), ref, name, caseStatus, addedAt: Date.now(),
        order: null, completedAt: null, pendingRemoval: false,
      };
      patients.set(patient.id, patient);
      changed = true;
    }
  }

  for (const p of patients.values()) {
    const gone = !seen.has(p.ref);
    if (gone && !p.order) {
      patients.delete(p.id);
      changed = true;
    } else if (p.pendingRemoval !== gone) {
      p.pendingRemoval = gone; // left EVisionCare but imaging still pending
      changed = true;
    }
  }
  return changed;
}

function tokenMatches(value) {
  const a = Buffer.from(String(value || ''));
  const b = Buffer.from(EXTENSION_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Live updates (SSE)
// ---------------------------------------------------------------------------
const clients = new Set();

function broadcast() {
  const payload = `data: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of clients) res.write(payload);
}

// Keep idle connections alive through proxies.
setInterval(() => {
  for (const res of clients) res.write(': ping\n\n');
}, 25000).unref();

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

function cleanTime(value) {
  return typeof value === 'string' && TIME_RE.test(value) ? value : '';
}

/**
 * Turns an untrusted order from the browser into a clean order that only
 * contains tests/options present in the catalogue.
 */
function sanitizeOrder(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('Order is missing.');

  const sections = [];
  for (const section of CATALOGUE.sections) {
    const rawSection = (raw.sections || {})[section.id] || {};
    const tests = [];

    for (const test of section.tests) {
      const rawTest = (rawSection.tests || {})[test.id];
      if (!rawTest || rawTest.selected !== true) continue;

      const options = {};
      for (const group of test.groups || []) {
        const chosen = (rawTest.options || {})[group.id];
        const valid = group.choices.find((c) => c.id === chosen);
        options[group.id] = (valid || group.choices[0]).id;
      }
      tests.push({ id: test.id, options, time: cleanTime(rawTest.time) });
    }

    const notes = section.notes ? cleanText(rawSection.notes, 500) : '';
    if (tests.length || notes) sections.push({ id: section.id, tests, notes });
  }

  if (!sections.length) throw new Error('Select at least one imaging test or add an instruction.');

  const destination = DESTINATIONS.includes(raw.destination) ? raw.destination : null;
  if (!destination) throw new Error('Choose where to send the patient afterwards.');

  return {
    sections,
    destination,
    doctor: cleanText(raw.doctor, 60),
  };
}

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------
function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  const aliases = { '/': 'index.html', '/tech': 'tech.html' };
  const rel = aliases[pathname] || decodeURIComponent(pathname).replace(/^\/+/, '');
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
async function handleApi(req, res, pathname) {
  const parts = pathname.split('/').filter(Boolean); // ['api', ...]

  // GET /api/events  -> live stream
  if (req.method === 'GET' && parts[1] === 'events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }

  // GET /api/state
  if (req.method === 'GET' && parts[1] === 'state') return sendJson(res, 200, snapshot());

  // POST /api/extension/patients  { patients: [{ name, caseStatus, ref }] }
  // Called by the EVisionCare extension with the full current patient list.
  if (parts[1] === 'extension' && parts[2] === 'patients') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Extension-Token');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed.' });
    if (!tokenMatches(req.headers['x-extension-token'])) return sendJson(res, 401, { error: 'Bad extension token.' });
    const body = await readJson(req);
    if (syncFromExtension(body.patients)) broadcast();
    return sendJson(res, 200, { ok: true, count: patients.size });
  }

  // PUT /api/queue  { ids: [...] }  -> reorder waiting patients.
  // `ids` may be a subset (e.g. one machine's tab): those patients are
  // rearranged among the queue slots they already hold; others don't move.
  if (req.method === 'PUT' && parts[1] === 'queue' && parts.length === 2) {
    const body = await readJson(req);
    if (!Array.isArray(body.ids) || body.ids.length > 500) return sendJson(res, 400, { error: 'Expected { ids: [...] }.' });
    const moving = [...new Set(body.ids)]
      .map((id) => patients.get(id))
      .filter((p) => p && p.order && p.order.status === 'queued');
    const slots = moving.map((p) => p.order.position).sort((a, b) => a - b);
    moving.forEach((p, i) => { p.order.position = slots[i]; });
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  if (parts[1] !== 'patients') return sendJson(res, 404, { error: 'Not found.' });

  const patient = patients.get(parts[2]);
  if (!patient) return sendJson(res, 404, { error: 'Patient not found.' });

  // POST /api/patients/:id/complete -> imaging finished: discard the request
  if (req.method === 'POST' && parts[3] === 'complete') {
    if (!patient.order) return sendJson(res, 400, { error: 'No imaging requested for this patient.' });
    patient.order = null;
    patient.completedAt = Date.now();
    // If EVisionCare no longer lists them, they can go now.
    if (patient.pendingRemoval) patients.delete(patient.id);
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // PUT /api/patients/:id/order  -> create or replace the imaging request
  if (req.method === 'PUT' && parts[3] === 'order') {
    const body = await readJson(req);
    let order;
    try {
      order = sanitizeOrder(body);
    } catch (e) {
      return sendJson(res, 400, { error: e.message });
    }
    const previous = patient.order;
    patient.order = {
      ...order,
      status: previous ? previous.status : 'queued',
      position: previous ? previous.position : nextPosition++,
      requestedAt: previous ? previous.requestedAt : Date.now(),
      updatedAt: Date.now(),
    };
    broadcast();
    return sendJson(res, 200, patient);
  }

  // DELETE /api/patients/:id/order -> cancel the imaging request
  if (req.method === 'DELETE' && parts[3] === 'order') {
    patient.order = null;
    if (patient.pendingRemoval) patients.delete(patient.id);
    broadcast();
    return sendJson(res, 200, { ok: true });
  }

  // PATCH /api/patients/:id/order  { status }
  if (req.method === 'PATCH' && parts[3] === 'order') {
    if (!patient.order) return sendJson(res, 400, { error: 'No imaging requested for this patient.' });
    const body = await readJson(req);
    if (!STATUSES.includes(body.status)) return sendJson(res, 400, { error: 'Unknown status.' });
    patient.order.status = body.status;
    patient.order.updatedAt = Date.now();
    broadcast();
    return sendJson(res, 200, patient);
  }

  return sendJson(res, 405, { error: 'Method not allowed.' });
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed.' });
    serveStatic(req, res, pathname);
  } catch (err) {
    if (!res.headersSent) sendJson(res, err.status || 500, { error: err.status ? err.message : 'Server error.' });
    if (!err.status) console.error(err);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MEC Imaging Portal running at http://${HOST}:${PORT}`);
  if (!process.env.EXTENSION_TOKEN) console.log(`Extension token (set EXTENSION_TOKEN to fix it): ${EXTENSION_TOKEN}`);
});
