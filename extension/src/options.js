'use strict';
const { DEFAULT_SETTINGS, compileMatcher } = globalThis.PRDeslop;
const $ = (id) => document.getElementById(id);

function fill(s) {
  $('patterns').value = s.patterns;
  $('enabled').checked = !!s.enabled;
  $('replaceViewedCounter').checked = !!s.replaceViewedCounter;
  $('autoMarkViewed').checked = !!s.autoMarkViewed;
  $('descriptionAccordion').checked = !!s.descriptionAccordion;
  $('descriptionStartCollapsed').checked = !!s.descriptionStartCollapsed;
  $('approveButton').checked = !!s.approveButton;
  for (const r of document.querySelectorAll('input[name="singleFileMode"]')) r.checked = r.value === s.singleFileMode;
  updateTester();
}

function read() {
  const mode = document.querySelector('input[name="singleFileMode"]:checked');
  return {
    patterns: $('patterns').value,
    enabled: $('enabled').checked,
    replaceViewedCounter: $('replaceViewedCounter').checked,
    autoMarkViewed: $('autoMarkViewed').checked,
    descriptionAccordion: $('descriptionAccordion').checked,
    descriptionStartCollapsed: $('descriptionStartCollapsed').checked,
    approveButton: $('approveButton').checked,
    singleFileMode: mode ? mode.value : DEFAULT_SETTINGS.singleFileMode,
  };
}

function updateTester() {
  const path = $('tester').value.trim();
  const out = $('tester-result');
  if (!path) {
    out.textContent = '';
    out.className = '';
    return;
  }
  const hit = compileMatcher($('patterns').value)(path);
  out.textContent = hit ? 'hidden as a test file' : 'shown';
  out.className = hit ? 'yes' : 'no';
}

function save(values) {
  chrome.storage.sync.set(values, () => {
    $('saved').textContent = chrome.runtime.lastError ? `Not saved: ${chrome.runtime.lastError.message}` : 'Saved';
    setTimeout(() => ($('saved').textContent = ''), 2000);
  });
}

chrome.storage.sync.get(DEFAULT_SETTINGS, fill);
$('tester').addEventListener('input', updateTester);
$('patterns').addEventListener('input', updateTester);
$('save').addEventListener('click', () => save(read()));
$('reset').addEventListener('click', () => {
  fill(DEFAULT_SETTINGS);
  save({ ...DEFAULT_SETTINGS });
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'sync' && changes.enabled) $('enabled').checked = !!changes.enabled.newValue;
});
