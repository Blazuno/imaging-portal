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
const MAX_BODY_BYTES = 16 * 1024;

// ---------------------------------------------------------------------------
// Imaging catalogue (the single source of truth for what can be ordered)
// ---------------------------------------------------------------------------
const CATALOGUE = require('./public/js/catalogue.js');

const DESTINATIONS = ['waiting-room', 'see-after', 'checkout'];
const STATUSES = ['queued', 'in-progress'];

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------
/** @type {Map<string, {id:string,name:string,addedAt:number,order:object|null}>} */
const patients = new Map();

function newId() {
  return crypto.randomBytes(8).toString('hex');
}

function snapshot() {
  return { patients: [...patients.values()] };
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
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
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

  if (parts[1] !== 'patients') return sendJson(res, 404, { error: 'Not found.' });

  // POST /api/patients  { name }
  if (req.method === 'POST' && parts.length === 2) {
    const body = await readJson(req);
    const name = cleanText(body.name, 40);
    if (!name) return sendJson(res, 400, { error: 'Enter the patient\'s first name and last initial.' });
    const patient = { id: newId(), name, addedAt: Date.now(), order: null };
    patients.set(patient.id, patient);
    broadcast();
    return sendJson(res, 201, patient);
  }

  const patient = patients.get(parts[2]);
  if (!patient) return sendJson(res, 404, { error: 'Patient not found.' });

  // DELETE /api/patients/:id   (also used when imaging is complete)
  if (req.method === 'DELETE' && parts.length === 3) {
    patients.delete(patient.id);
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
      requestedAt: previous ? previous.requestedAt : Date.now(),
      updatedAt: Date.now(),
    };
    broadcast();
    return sendJson(res, 200, patient);
  }

  // DELETE /api/patients/:id/order -> cancel the imaging request
  if (req.method === 'DELETE' && parts[3] === 'order') {
    patient.order = null;
    broadcast();
    return sendJson(res, 200, patient);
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
});
