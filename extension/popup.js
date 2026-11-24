const statusEl = document.getElementById('status');
chrome.storage.local.get(['lastSync', 'portalUrl'], ({ lastSync, portalUrl }) => {
  document.getElementById('open-portal').href = portalUrl || 'https://localhost:3000';
  if (!lastSync) return;
  const when = new Date(lastSync.time).toLocaleTimeString();
  if (lastSync.ok) {
    statusEl.textContent = `✓ Sent ${lastSync.count} patient${lastSync.count === 1 ? '' : 's'} at ${when}.`;
    statusEl.className = 'msg ok';
  } else {
    statusEl.textContent = `Last attempt at ${when} failed: ${lastSync.error}`;
    statusEl.className = 'msg error';
  }
});
