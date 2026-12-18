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

chrome.storage.local.get('showAddPatient', ({ showAddPatient }) => {
  document.getElementById('add-box').hidden = showAddPatient === false;
});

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

// ---- Checkout Notes check: shows why the Ready For Checkout card did or didn't appear.
const coBox = document.getElementById('co-box');
const coStatus = document.getElementById('co-status');
const coRetry = document.getElementById('co-retry');
const WHY = {
  'no-patient': (n) => `The portal has no patient named "${n}". The name must match the portal's (same words, any order).`,
  'no-checkout': (n) => `"${n}" is on the portal, but has no open ticket in the checkout queue (none sent, or already completed).`,
  ambiguous: (n) => `More than one "${n}" has a checkout ticket on the portal, so nothing is offered.`,
  empty: (n) => `"${n}"'s checkout ticket has nothing to write (no products, samples or follow-up).`,
  'old-server': () => 'The portal is running an older version without this feature. Update the portal and restart it.',
  'bad-token': () => 'The portal refused the extension token. Check it in Options.',
  'no-token': () => 'No extension token set. Click Options and enter it.',
  unreachable: () => 'Couldn\'t reach the portal. Is it running?',
  http: () => 'The portal gave an error.',
  'no-answer': () => 'No answer from the extension\'s background. Reload the extension, then refresh this tab.',
};
function checkoutCheck(retry) {
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab || !/^https:\/\/miltoneyecare\.2on-myevc\.com\//.test(tab.url || '')) return;
    coBox.hidden = false;
    chrome.tabs.sendMessage(tab.id, { type: 'checkout-check', retry: !!retry }, (r) => {
      if (chrome.runtime.lastError || !r) {
        coStatus.textContent = 'This tab is running an older copy of the extension. Refresh the eVisionCare tab (F5).';
        coStatus.className = 'msg small error';
        return;
      }
      coRetry.hidden = !r.window;
      if (!r.window) {
        coStatus.textContent = 'The doctor\'s "Ready For Checkout" window isn\'t open in this tab. In eVisionCare, send the patient to Checkout (the window with "Checkout Notes:" and "New Recalls").';
        coStatus.className = 'msg small';
        return;
      }
      const l = r.lookup;
      if (retry) { coStatus.textContent = `Found the window for "${r.name}". Checking the portal again…`; coStatus.className = 'msg small'; setTimeout(() => checkoutCheck(false), 2500); return; }
      if (!l) { coStatus.textContent = `Found the window for "${r.name}". Waiting for the portal's answer…`; coStatus.className = 'msg small'; return; }
      if (l.found) { coStatus.textContent = `Found the window for "${r.name}" and their portal ticket. The card was offered (it's shown once per patient; "Check again" shows it again).`; coStatus.className = 'msg small ok'; return; }
      coStatus.textContent = `Found the window for "${r.name}". ${(WHY[l.reason] || (() => 'Nothing to offer.'))(r.name)}${l.status ? ` (HTTP ${l.status})` : ''}`;
      coStatus.className = 'msg small error';
    });
  });
}
coRetry.addEventListener('click', () => checkoutCheck(true));
checkoutCheck(false);

// RKT runs on the exam screen: does the extension see the exam boxes, the RKT Helper, a matching file?
const RKT_HELPER_LATEST = 2; // tools/rkt-helper VERSION
const rktBox = document.getElementById('rkt-box');
const rktStatus = document.getElementById('rkt-status');
const rktDetailEl = document.getElementById('rkt-detail');
const rktRetry = document.getElementById('rkt-retry');
function rktCheck(retry) {
  chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
    if (!tab || !/^https:\/\/miltoneyecare\.2on-myevc\.com\//.test(tab.url || '')) return;
    chrome.tabs.sendMessage(tab.id, { type: 'rkt-check', retry: !!retry }, (r) => {
      if (chrome.runtime.lastError || !r || !r.exam) return; // not on an exam screen: say nothing
      rktBox.hidden = false; rktRetry.hidden = false;
      const say = (t, cls) => { rktStatus.textContent = t; rktStatus.className = `msg small ${cls || ''}`; };
      rktDetailEl.hidden = !r.read;
      if (r.read) {
        rktDetailEl.textContent = `Read on screen: ${r.read}`
          + (r.scores ? `\n${r.scores.map((x) => `${x.file} (${x.time}): ${x.hits} match, ${x.misses} differ`).join('\n')}` : '');
      }
      if (!r.filled) return say('Exam screen found, but the Keratometry / Auto 1 boxes are empty. Import the XML first.');
      if (!r.helper) return say(`${r.error || 'RKT Helper not reachable'}. Open the RKT Helper on this computer.`, 'error');
      if (retry) { say('Checking again…'); setTimeout(() => rktCheck(false), 3000); return; }
      if ((r.helperVersion || 1) < RKT_HELPER_LATEST) return say(`The RKT Helper on this computer is an older version (v${r.helperVersion || 1}); its notes use the old layout. Replace it with the latest rkt_helper (v${RKT_HELPER_LATEST}) and restart it.${r.match ? ` Matched ${r.match}.` : ''}`, 'error');
      if (r.match) return say(`Matched ${r.match}. The card was offered ("Check again" shows it again).`, 'ok');
      say(`None of the ${r.files} newest RKT files matches the values on screen (a file needs 3+ matching boxes and few that differ).`, 'error');
    });
  });
}
rktRetry.addEventListener('click', () => rktCheck(true));
rktCheck(false);

// eVisionCare API (setup): test the API from this tab, and record the shape of
// eVisionCare's own calls (field names / types only) to send for the integration.
const evcBox = document.getElementById('evc-box');
const evcOut = document.getElementById('evc-test-out');
const evcRecord = document.getElementById('evc-record');
const evcCount = document.getElementById('evc-count');
let evcLastTest = null;
function evcRefresh() {
  chrome.storage.local.get({ evcApiMap: {}, evcRecord: false, evcLastTest: null }, (s) => {
    evcRecord.checked = !!s.evcRecord;
    evcLastTest = s.evcLastTest;
    const n = Object.keys(s.evcApiMap).length;
    const calls = Object.values(s.evcApiMap).reduce((t, c) => t + c.count, 0);
    evcCount.textContent = n ? `${n} kinds of call recorded (${calls} calls).` : (s.evcRecord ? 'Recording: nothing yet. Use eVisionCare as usual.' : 'Not recording.');
  });
}
chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab || !/^https:\/\/miltoneyecare\.2on-myevc\.com\//.test(tab.url || '')) return;
  evcBox.hidden = false;
  evcRefresh();
  document.getElementById('evc-test').addEventListener('click', () => {
    evcOut.hidden = false; evcOut.textContent = 'Asking eVisionCare…';
    chrome.tabs.sendMessage(tab.id, { type: 'evc-api-test' }, (r) => {
      if (chrome.runtime.lastError || !r) { evcOut.textContent = 'No answer: refresh the eVisionCare tab (F5) and try again.'; return; }
      evcOut.textContent = r.ok
        ? `API answered: ${r.rows} open appointment(s) today.\nFields: ${Object.entries(r.fields || {}).map(([k, t]) => `${k}:${t}`).join(', ') || '(no rows)'}`
        : `API didn't answer: ${r.error}`;
      chrome.storage.local.set({ evcLastTest: { at: new Date().toISOString(), ok: r.ok, rows: r.rows, error: r.error || null, fields: r.fields || null } }, evcRefresh);
    });
  });
});
evcRecord.addEventListener('change', () => chrome.storage.local.set({ evcRecord: evcRecord.checked }, evcRefresh));
document.getElementById('evc-copy').addEventListener('click', () => {
  chrome.storage.local.get({ evcApiMap: {}, evcLastTest: null }, (s) => {
    const text = JSON.stringify({ extension: chrome.runtime.getManifest().version, test: s.evcLastTest, calls: s.evcApiMap }, null, 1);
    navigator.clipboard.writeText(text).then(() => { evcCount.textContent = `Copied (${Math.round(text.length / 1024)} KB). Paste it into the chat with Claude.`; },
      () => { evcCount.textContent = 'Couldn\'t copy.'; });
  });
});
document.getElementById('evc-clear').addEventListener('click', () => {
  if (confirm('Clear the recorded eVisionCare calls?')) chrome.storage.local.set({ evcApiMap: {}, evcLastTest: null }, evcRefresh);
});
