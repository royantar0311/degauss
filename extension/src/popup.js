'use strict';
const { DEFAULT_SETTINGS } = globalThis.PRDeslop;
const $ = (id) => document.getElementById(id);
let tabId = null;

function render(status) {
  const statusEl = $('status');
  const btn = $('toggle-page');
  if (!status || !status.onFilesPage) {
    statusEl.textContent = 'Open a pull request’s “Files changed” tab to use this.';
    btn.hidden = true;
    return;
  }
  const n = status.testCount;
  const files = `${n} test file${n === 1 ? '' : 's'}`;
  if (!status.enabled) {
    statusEl.textContent = `Turned off. ${n ? `${files} on this page.` : ''}`;
    btn.hidden = true;
    return;
  }
  if (n === 0) {
    statusEl.textContent = 'No test files on this page.';
    btn.hidden = true;
    return;
  }
  statusEl.textContent = status.revealed ? `${files} shown on this page.` : `${files} hidden on this page.`;
  btn.hidden = false;
  btn.textContent = status.revealed ? 'Hide test files on this page' : 'Show test files on this page';
  btn.onclick = () => send({ type: 'pr-deslop:set-revealed', revealed: !status.revealed });
}

function send(msg) {
  if (tabId == null) return render(null);
  chrome.tabs.sendMessage(tabId, msg, (res) => {
    if (chrome.runtime.lastError) return render(null); // no content script in this tab
    render(res);
  });
}

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  tabId = tabs && tabs[0] ? tabs[0].id : null;
  send({ type: 'pr-deslop:status' });
});

chrome.storage.sync.get(DEFAULT_SETTINGS, (s) => {
  $('enabled').checked = !!s.enabled;
});
$('enabled').addEventListener('change', (e) => {
  chrome.storage.sync.set({ enabled: e.target.checked }, () => setTimeout(() => send({ type: 'pr-deslop:status' }), 150));
});
$('options').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});
