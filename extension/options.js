const DEFAULTS = {
  portalUrl: 'https://localhost:3000', token: '', nameOrder: 'first-last', excludedStatuses: 'Closed', excludedDoctors: 'Rep', showAddPatient: true,
};
const form = document.getElementById('form');
const msg = document.getElementById('msg');

const toHttps = (url) => String(url || '').replace(/^http:\/\//i, 'https://');

chrome.storage.local.get(Object.keys(DEFAULTS), (data) => {
  const values = { ...DEFAULTS, ...data };
  values.portalUrl = toHttps(values.portalUrl); // the portal is https:// only
  for (const [k, v] of Object.entries(values)) {
    if (form[k].type === 'checkbox') form[k].checked = v !== false; else form[k].value = v;
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  msg.className = 'msg';
  let origin;
  try {
    form.portalUrl.value = toHttps(form.portalUrl.value.trim());
    origin = new URL(form.portalUrl.value).origin;
  } catch {
    msg.textContent = 'That portal address isn’t a valid URL.';
    msg.className = 'msg error';
    return;
  }
  // localhost is allowed by default; any other address needs permission once.
  const granted = await chrome.permissions.request({ origins: [`${origin}/*`] }).catch(() => false);
  if (!granted) {
    msg.textContent = 'Permission to contact the portal was not granted.';
    msg.className = 'msg error';
    return;
  }
  await chrome.storage.local.set({
    portalUrl: origin,
    token: form.token.value.trim(),
    nameOrder: form.nameOrder.value,
    excludedStatuses: form.excludedStatuses.value,
    excludedDoctors: form.excludedDoctors.value,
    showAddPatient: form.showAddPatient.checked,
  });
  msg.textContent = 'Saved. The patient list will be sent within a few seconds while eVisionCare is open.';
});
