// Sends the patient list from the eVisionCare tab to the MEC Imaging Portal.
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

chrome.runtime.onInstalled.addListener(() => {
  upgradeSavedUrl();
  addToOpenTabs();
});

async function settings() {
  await upgradeSavedUrl();
  const data = await chrome.storage.local.get(['portalUrl', 'token']);
  return { ...DEFAULTS, ...data };
}

async function send(patients) {
  const { portalUrl, token } = await settings();
  const status = { time: Date.now(), count: patients.length, ok: false, error: '' };
  try {
    if (!token) throw new Error('No extension token set. Open the extension options.');
    const res = await fetch(`${portalUrl.replace(/\/+$/, '')}/api/extension/patients`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Extension-Token': token },
      body: JSON.stringify({ patients }),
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

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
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
    send(msg.patients).then(reply);
    return true; // reply asynchronously
  }
  return false;
});
