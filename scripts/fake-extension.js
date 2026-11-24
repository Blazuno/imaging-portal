// Stand-in for the EVisionCare extension, for testing without EVisionCare.
// Sends a made-up patient list to the portal every few seconds, adding and
// removing patients over time the way a real clinic day would.
//
//   EXTENSION_TOKEN=dev npm start           (terminal 1)
//   EXTENSION_TOKEN=dev npm run fake-ext    (terminal 2)

const URL_ = process.env.PORTAL_URL || 'http://localhost:3000';
const TOKEN = process.env.EXTENSION_TOKEN;
const INTERVAL_MS = Number(process.env.INTERVAL_MS) || 5000;

if (!TOKEN) {
  console.error('Set EXTENSION_TOKEN to the same value the server uses.');
  process.exit(1);
}

const NAMES = ['Jane D.', 'Sam K.', 'Priya S.', 'Omar H.', 'Lucy W.', 'Mateo R.', 'Grace L.', 'Ahmed N.'];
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

async function send() {
  const patients = roster.map((p) => ({
    ref: p.ref,
    name: p.name,
    doctor: p.doctor,
  }));
  try {
    const res = await fetch(`${URL_}/api/extension/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Extension-Token': TOKEN },
      body: JSON.stringify({ patients }),
    });
    const body = await res.json();
    console.log(new Date().toLocaleTimeString(), res.status, `${patients.length} sent`, body.error || '');
  } catch (err) {
    console.log('Portal not reachable:', err.message);
  }
}

send();
setInterval(() => { tick(); send(); }, INTERVAL_MS);
