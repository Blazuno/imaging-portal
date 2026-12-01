// Stand-in for the EVisionCare extension, for testing without EVisionCare.
// Sends a made-up patient list to the portal every few seconds, adding and
// removing patients over time the way a real clinic day would.
//
//   EXTENSION_TOKEN=dev npm start           (terminal 1; start it first so the certificate exists)
//   EXTENSION_TOKEN=dev npm run fake-ext    (terminal 2)

const fs = require('fs');
const path = require('path');
const https = require('https');

const URL_ = process.env.PORTAL_URL || 'https://localhost:3000';
// Trust the clinic CA that the server created (data/tls/ca.crt).
const CA_FILE = path.join(__dirname, '..', 'data', 'tls', 'ca.crt');
const TOKEN = process.env.EXTENSION_TOKEN;
const INTERVAL_MS = Number(process.env.INTERVAL_MS) || 5000;

if (!TOKEN) {
  console.error('Set EXTENSION_TOKEN to the same value the server uses.');
  process.exit(1);
}

const NAMES = ['Jane Doe', 'Sam Kim', 'Priya Shah', 'Omar Hassan', 'Lucy Wong', 'Mateo Ruiz', 'Grace Lee', 'Ahmed Nasser'];
// "Dr Name" values as eVisionCare shows them (see evcNames in auth.js).
const DOCTORS = (process.env.FAKE_DOCTORS || 'Dr. Keren,Dr. Gurkamal,Dr. Alisa,Dr. Lauren,Dr. Anamika').split(',');
const STEPS = 4; // how many updates a patient stays before leaving (roughly)

// Each simulated patient: { ref, name, step }
let roster = NAMES.slice(0, 4).map((name, i) => ({
  ref: `case-${i + 1}`, name, doctor: DOCTORS[i % DOCTORS.length], step: i % STEPS,
}));
let nextRef = roster.length + 1;

function tick() {
  // Move everyone along; patients past the last step leave the clinic.
  roster.forEach((p) => { if (Math.random() < 0.3) p.step += 1; });
  roster = roster.filter((p) => p.step < STEPS + 2);
  // Occasionally someone new checks in.
  if (Math.random() < 0.4 && roster.length < 8) {
    roster.push({
      ref: `case-${nextRef}`, name: NAMES[(nextRef - 1) % NAMES.length],
      doctor: DOCTORS[(nextRef - 1) % DOCTORS.length], step: 0,
    });
    nextRef += 1;
  }
}

/** POST JSON over http or https (trusting the clinic CA for https). */
function post(url, data) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? https : require('http');
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Extension-Token': TOKEN, 'Content-Length': Buffer.byteLength(data) },
  };
  if (u.protocol === 'https:' && fs.existsSync(CA_FILE)) options.ca = fs.readFileSync(CA_FILE);
  return new Promise((resolve, reject) => {
    const req = lib.request(u, options, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

async function send() {
  const patients = roster.map((p) => ({
    ref: p.ref,
    name: p.name,
    doctor: p.doctor,
  }));
  try {
    const res = await post(`${URL_}/api/extension/patients`, JSON.stringify({ patients }));
    const body = JSON.parse(res.body || '{}');
    console.log(new Date().toLocaleTimeString(), res.status, `${patients.length} sent`, body.error || '');
  } catch (err) {
    console.log('Portal not reachable:', err.message);
  }
}

send();
setInterval(() => { tick(); send(); }, INTERVAL_MS);
