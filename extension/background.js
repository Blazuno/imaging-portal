// Sends the patient list from the eVisionCare tab to the Milton Eye Care Portal.
// (Sent from here rather than from the page itself, so eVisionCare's own
// security rules don't interfere and the token never touches that page.)

const DEFAULTS = { portalUrl: 'https://localhost:3000', token: '' };

// Let the content script keep its page cache in session storage
// (memory only, cleared when the browser closes).
chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_AND_UNTRUSTED_CONTEXTS' }).catch(() => {});

// The portal only answers on https:// now. Older setups saved an http://
// address; switch it to https:// (same computer and port) and save it.
const toHttps = (url) => String(url || '').replace(/^http:\/\//i, 'https://');

async function upgradeSavedUrl() {
  const { portalUrl } = await chrome.storage.local.get('portalUrl');
  if (portalUrl && /^http:\/\//i.test(portalUrl)) {
    await chrome.storage.local.set({ portalUrl: toHttps(portalUrl) });
  }
}
// When the extension is installed or reloaded, eVisionCare tabs that are
// already open don't get the page script until refreshed. Add it to them now.
async function addToOpenTabs() {
  const tabs = await chrome.tabs.query({ url: 'https://miltoneyecare.2on-myevc.com/*' });
  for (const tab of tabs) {
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] }).catch(() => {});
  }
}

// ---- Keep the last list, so the portal holds it while nobody is on the
// eVisionCare dashboard (other tab, other page, tab closed, portal restart).
const today = () => new Date().toDateString();

async function cacheList(patients, closed) {
  await chrome.storage.local.set({ cachedList: { day: today(), time: Date.now(), patients, closed } });
}

async function resendCachedList() {
  const { cachedList, lastSync } = await chrome.storage.local.get(['cachedList', 'lastSync']);
  if (!cachedList) return;
  if (cachedList.day !== today()) {
    await chrome.storage.local.remove('cachedList'); // yesterday's patients: drop
    return;
  }
  if (lastSync && lastSync.ok && Date.now() - lastSync.time < 50000) return; // sent recently
  await send(cachedList.patients, cachedList.closed || []);
}

function startHeartbeat() {
  chrome.alarms.create('resend', { periodInMinutes: 1 });
}
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === 'resend') resendCachedList(); });
chrome.runtime.onStartup.addListener(() => { startHeartbeat(); resendCachedList(); });

// ---- Several computers can run this extension.
// sourceId: this computer's own random id, so the portal keeps each computer's
// list separately and merges them. refSecret: made from the clinic's token,
// the same on every computer, so a patient gets the same id everywhere.
async function ensureIds() {
  const { sourceId, token, refSecret, refSecretFor } = await chrome.storage.local.get(['sourceId', 'token', 'refSecret', 'refSecretFor']);
  if (!sourceId) {
    const id = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await chrome.storage.local.set({ sourceId: id });
  }
  if (!token) return;
  const tokenHash = await sha256(`token|${token}`);
  if (refSecret && refSecretFor === tokenHash) return;
  await chrome.storage.local.set({ refSecret: await sha256(`mec-patient-ref|${token}`), refSecretFor: tokenHash });
}
async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.token) ensureIds();
  if (area === 'local' && changes.showAddPatient) setupMenu();
});
ensureIds();

chrome.runtime.onStartup.addListener(setupMenu);
chrome.runtime.onInstalled.addListener((details) => {
  setupMenu();
  // After an update, the cached list may use ids made the old way: drop it
  // (the eVisionCare page sends a fresh one within seconds).
  if (details.reason === 'update') chrome.storage.local.remove(['cachedList', 'salt']);
  upgradeSavedUrl();
  addToOpenTabs();
  startHeartbeat();
});

async function settings() {
  await upgradeSavedUrl();
  const data = await chrome.storage.local.get(['portalUrl', 'token']);
  return { ...DEFAULTS, ...data };
}

async function send(patients, closed = []) {
  const { portalUrl, token } = await settings();
  await ensureIds();
  const { sourceId } = await chrome.storage.local.get('sourceId');
  const status = { time: Date.now(), count: patients.length, ok: false, error: '' };
  try {
    if (!token) throw new Error('No extension token set. Open the extension options.');
    const res = await fetch(`${portalUrl.replace(/\/+$/, '')}/api/extension/patients`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'X-Extension-Token': token,
        'X-Extension-Version': chrome.runtime.getManifest().version, 'X-Extension-Source': sourceId || '',
      },
      body: JSON.stringify({ patients, closed }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `Portal answered ${res.status}`);
    status.ok = true;
  } catch (err) {
    status.error = err.message === 'Failed to fetch'
      ? `Can't reach the portal at ${portalUrl}. Is the server running, and is the clinic certificate installed on this computer?`
      : err.message;
  }
  await chrome.storage.local.set({ lastSync: status });
  chrome.action.setBadgeText({ text: status.ok ? '' : '!' });
  chrome.action.setBadgeBackgroundColor({ color: '#c62828' });
  return status;
}

// ---- "Add to portal": one patient (selected or highlighted in eVisionCare).
async function addPatient({ name, doctorUsername = '', rep = false }) {
  const { portalUrl, token } = await settings();
  if (!token) return { ok: false, error: 'No extension token set. Open the extension options.' };
  try {
    const res = await fetch(`${portalUrl.replace(/\/+$/, '')}/api/extension/add-patient`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Extension-Token': token, 'X-Extension-Version': chrome.runtime.getManifest().version },
      body: JSON.stringify({ name, doctorUsername, rep }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: body.error || `Portal answered ${res.status}` };
    return body;
  } catch {
    return { ok: false, error: `Can't reach the portal at ${portalUrl}.` };
  }
}
const addedText = (r) => (r.ok
  ? (r.existing ? `${r.name} is already on the portal's list.` : `${r.name} added to the portal${r.doctor ? ` (${r.doctor})` : ''}.`)
  : `Not added: ${r.error}`);

function setupMenu() {
  chrome.contextMenus.removeAll(async () => {
    const { showAddPatient } = await chrome.storage.local.get('showAddPatient');
    if (showAddPatient === false) return; // hidden in Options
    chrome.contextMenus.create({
      id: 'mec-add-patient', title: 'Add "%s" to the Milton Eye Care Portal', contexts: ['selection'],
      documentUrlPatterns: ['https://miltoneyecare.2on-myevc.com/*'],
    });
  });
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== 'mec-add-patient' || !tab) return;
  const opts = { frameId: info.frameId || 0 };
  // The page tidies the name the same way as the list ("DOE, JANE" -> "Jane Doe").
  chrome.tabs.sendMessage(tab.id, { type: 'tidy-name', text: info.selectionText }, opts, async (resp) => {
    void chrome.runtime.lastError;
    const name = (resp && resp.name) || String(info.selectionText || '').trim();
    const r = await addPatient({ name });
    chrome.tabs.sendMessage(tab.id, { type: 'toast', text: addedText(r), ok: r.ok }, () => void chrome.runtime.lastError);
  });
});

const RKT_HELPER_PORT = 47321; // RKT Helper (tools/rkt-helper) listens here, this computer only
const RECALL_APP_PORT = 47322; // the Recall app (recall_app.py) listens here, this computer only
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  // RKT Helper (a small app on this computer): the newest RKT files, for the exam screen.
  if (msg && msg.type === 'rkt-recent') {
    (async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${RKT_HELPER_PORT}/rkt/recent`, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
        const body = await res.json();
        reply(body.ok ? { ok: true, data: body.data, version: body.version || 1 } : { ok: false, error: body.error || 'no files', version: body.version || 1 });
      } catch (e) { reply({ ok: false, error: 'RKT Helper isn\'t running on this computer' }); }
    })();
    return true;
  }
  // Recall app (on this computer): who was texted and still needs "Recall sent" in eVisionCare's notes.
  if (msg && msg.type === 'recall-pending') {
    (async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${RECALL_APP_PORT}/recall/pending`, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
        let body = null;
        try { body = await res.json(); } catch { /* not the Recall app */ }
        if (!body) reply({ ok: false, error: `something else is using port ${RECALL_APP_PORT} (HTTP ${res.status}), not the Recall app` });
        else reply(body.ok ? { ok: true, patients: body.patients || [], version: body.version || 1 } : { ok: false, error: `the Recall app said: ${body.error || res.status}` });
      } catch (e) {
        const timeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
        reply({ ok: false, error: timeout ? 'the Recall app didn\'t answer in time' : `nothing answered on 127.0.0.1:${RECALL_APP_PORT} (${String(e && e.message || e)})`, offline: !timeout });
      }
    })();
    return true;
  }
  if (msg && msg.type === 'recall-noted' && msg.name) {
    (async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${RECALL_APP_PORT}/recall/noted`, {
          method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(3000),
          headers: { 'Content-Type': 'application/json', 'X-Recall-Notes': '1' },
          body: JSON.stringify({ name: String(msg.name), date: String(msg.date || '') }),
        });
        reply(await res.json());
      } catch (e) { reply({ ok: false, error: 'the Recall app isn\'t open on this computer' }); }
    })();
    return true;
  }
  if (msg && msg.type === 'checkout-notes' && msg.name) {
    (async () => {
      const { portalUrl, token } = await settings();
      if (!token) { reply({ found: false, reason: 'no-token' }); return; }
      try {
        const res = await fetch(`${portalUrl.replace(/\/+$/, '')}/api/extension/checkout-notes?name=${encodeURIComponent(msg.name)}`, { headers: { 'X-Extension-Token': token } });
        if (res.ok) reply(await res.json());
        else reply({ found: false, reason: res.status === 404 ? 'old-server' : res.status === 401 ? 'bad-token' : 'http', status: res.status });
      } catch (e) { reply({ found: false, reason: 'unreachable', error: String(e && e.message || e) }); }
    })();
    return true;
  }
  if (msg && msg.type === 'get-doctors') {
    (async () => {
      const { portalUrl, token } = await settings();
      try {
        const res = await fetch(`${portalUrl.replace(/\/+$/, '')}/api/extension/doctors`, { headers: { 'X-Extension-Token': token } });
        reply(res.ok ? (await res.json()).doctors : []);
      } catch { reply([]); }
    })();
    return true;
  }
  if (msg && msg.type === 'add-patient' && msg.name) {
    addPatient(msg).then((r) => reply({ ...r, text: addedText(r) }));
    return true;
  }
  if (msg && msg.type === 'seen') {
    // What the eVisionCare page shows (no patient data): for the popup.
    // "Found" and "not found" reports are kept apart: if the dashboard sits
    // inside another page, the outer page reports "not found" at the same
    // time the inner one reports "found". The popup prefers a recent "found".
    const seen = { time: Date.now(), found: !!msg.found, rows: Number(msg.rows) || 0, page: String(msg.page || '').slice(0, 100) };
    chrome.storage.local.set(seen.found ? { lastFound: seen } : { lastNotFound: seen });
    return false;
  }
  if (msg && msg.type === 'sync' && Array.isArray(msg.patients)) {
    const closed = Array.isArray(msg.closed) ? msg.closed : [];
    cacheList(msg.patients, closed).then(() => send(msg.patients, closed)).then(reply);
    return true; // reply asynchronously
  }
  return false;
});
