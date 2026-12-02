const statusEl = document.getElementById('status');
const seenEl = document.getElementById('seen');

function show(el, text, cls) {
  el.textContent = text;
  el.className = `msg ${cls || ''}`;
  el.hidden = false;
}

const ago = (t) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`;
};

const keys = ['lastSync', 'lastFound', 'lastNotFound', 'portalUrl', 'token', 'cachedList'];
chrome.storage.local.get(keys, ({ lastSync, lastFound, lastNotFound, portalUrl, token, cachedList }) => {
  document.getElementById('open-portal').href = portalUrl || 'https://localhost:3000';
  const recent = (s) => s && Date.now() - s.time < 40000;
  const lastSeen = recent(lastFound) ? lastFound : [lastFound, lastNotFound].filter(Boolean).sort((a, b) => b.time - a.time)[0];

  // 1. Is the eVisionCare dashboard being read?
  const holding = cachedList && cachedList.day === new Date().toDateString();
  if (holding && !recent(lastFound)) {
    const n = cachedList.patients.length;
    show(seenEl, `Holding the last list of ${n} patient${n === 1 ? '' : 's'} (read ${ago(cachedList.time)}). `
      + 'It updates again when the eVisionCare dashboard is back on screen.', 'ok');
  } else if (!lastSeen || Date.now() - lastSeen.time > 2 * 60 * 1000) {
    show(seenEl, 'Not seeing eVisionCare right now. Open the eVisionCare dashboard in this browser. '
      + 'If it is already open, refresh that tab (F5).', 'error');
  } else if (!lastSeen.found) {
    show(seenEl, `eVisionCare is open (${lastSeen.page}), but the patient list isn't on that page. `
      + 'Go to the Dashboard.', 'error');
  } else {
    show(seenEl, `Reading the eVisionCare dashboard: ${lastSeen.rows} patient${lastSeen.rows === 1 ? '' : 's'} to send `
      + `(checked ${ago(lastSeen.time)}).`, 'ok');
  }

  // 2. Did the portal receive it?
  if (!token) {
    show(statusEl, 'No extension token set. Click Options and enter it.', 'error');
  } else if (!lastSync) {
    show(statusEl, 'Nothing sent to the portal yet.', '');
  } else if (lastSync.ok) {
    show(statusEl, `Portal received ${lastSync.count} patient${lastSync.count === 1 ? '' : 's'} (${ago(lastSync.time)}).`, 'ok');
  } else {
    show(statusEl, `Sending failed (${ago(lastSync.time)}): ${lastSync.error}`, 'error');
  }
});

// ---- Add a patient: whoever is selected (or highlighted) on the eVisionCare tab.
const addName = document.getElementById('add-name');
const addHint = document.getElementById('add-hint');
const addResult = document.getElementById('add-result');
let picked = null;
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  const onEvc = tab && /^https:\/\/miltoneyecare\.2on-myevc\.com\//.test(tab.url || '');
  if (!onEvc) { addHint.textContent = 'Open eVisionCare in this tab, select a patient (or highlight their name), then open this again. Or type a name.'; return; }
  chrome.tabs.sendMessage(tab.id, { type: 'get-selected' }, (p) => {
    void chrome.runtime.lastError;
    if (p && p.name) {
      picked = p;
      addName.value = p.name;
      addHint.textContent = `From the ${p.from}${p.rep ? ' · Rep' : ''}:`;
    } else {
      addHint.textContent = 'Select a patient in eVisionCare (or highlight their name) and open this again, or type a name. Tip: right-click a highlighted name → Add to the portal.';
    }
  });
});
document.getElementById('add-btn').addEventListener('click', () => {
  const name = addName.value.trim();
  if (!name) { show(addResult, 'Type or select a name first.', 'error'); return; }
  const same = picked && picked.name === name;
  const doctorUsername = document.getElementById('add-doctor').value;
  chrome.runtime.sendMessage({ type: 'add-patient', name, doctorUsername, rep: same ? picked.rep : false }, (r) => {
    void chrome.runtime.lastError;
    show(addResult, (r && r.text) || 'Something went wrong.', r && r.ok ? 'ok' : 'error');
  });
});

// Optional doctor (the portal's doctor accounts); none = assign later in the portal.
chrome.runtime.sendMessage({ type: 'get-doctors' }, (list) => {
  void chrome.runtime.lastError;
  const sel = document.getElementById('add-doctor');
  for (const d of list || []) {
    const o = document.createElement('option');
    o.value = d.username; o.textContent = d.name;
    sel.append(o);
  }
});
