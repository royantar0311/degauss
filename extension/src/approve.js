// Degauss: a retro one-click Approve button (a pixel lightning bolt) on every tab of a pull request.
//
// It drives GitHub's own review dialog (the "Submit comments" button in the pull request header →
// Approve → Submit), so GitHub does the request, the permission checks and the CSRF token; nothing
// here talks to the network. The dialog is hidden while the button works it. A click charges for a
// second first: click again while it charges to cancel.
//
// Costs nothing off pull request pages: a 400 ms URL check, and a handful of lookups for GitHub's
// review button after each navigation. No MutationObserver except for the second a click takes.
(() => {
  'use strict';
  if (window.__prDeslopApproveLoaded) return;
  window.__prDeslopApproveLoaded = true;

  const { DEFAULT_SETTINGS } = globalThis.PRDeslop;
  const PR_RE = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/;
  const OWN = 'data-deslop';
  // GitHub's review button in the pull request header (new React pages, every tab).
  const TRIGGER_SEL = 'button[class*="ReviewMenuButton"]';
  // The review dialog's heading; the dialog is its closest [role="dialog"].
  const TITLE_ID = 'anchored-review-title';
  const CHARGE_MS = 1000;
  const LOOK_AT = [300, 1000, 2500, 5000, 10000, 20000]; // ms after a navigation
  const MESSAGE_MS = 5000;

  // 10×14 pixel bolt: ink outline, yellow with an orange edge and a white glint.
  const BOLT = [
    '.....KKKKK',
    '....KWYYOK',
    '....KYYOK.',
    '...KWYYK..',
    '...KYYOK..',
    '..KWYYYKKK',
    '..KYYYYYOK',
    '.KYYYYYOK.',
    '.KKKKYYOK.',
    '....KYOK..',
    '...KYYK...',
    '...KYOK...',
    '..KYK.....',
    '..KK......',
  ];
  const BOLT_COLORS = { K: '#1a1a2e', Y: '#ffd84d', O: '#ff9a3c', W: '#ffffff' };

  const LABELS = {
    idle: 'Approve',
    charging: 'Cancel', // while the charge bar fills
    working: 'Approving',
    done: 'Approved',
  };

  let settings = { ...DEFAULT_SETTINGS };
  let path = null;
  let pr = null; // "owner/repo/123" while on a pull request page
  let trigger = null; // GitHub's review button, once found for this page
  let lookTimers = [];
  let btn = null;
  let labelText = null; // a Text node: changing .data makes no childList records for other observers
  let state = 'idle'; // idle | charging | working | done | error | info
  let message = '';
  let chargeTimer = null;
  let messageTimer = null;
  const approved = new Set(); // pull requests approved from this tab

  try {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (s) => {
      settings = { ...DEFAULT_SETTINGS, ...s };
      look();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync' || !changes.approveButton) return;
      const v = changes.approveButton.newValue;
      settings.approveButton = v === undefined ? DEFAULT_SETTINGS.approveButton : v;
      look();
    });
  } catch (e) {
    /* extension reloaded: keep defaults */
  }

  // ---- page tracking ----
  function checkUrl() {
    if (location.pathname === path) return;
    path = location.pathname;
    const m = PR_RE.exec(path);
    const key = m ? `${m[1]}/${m[2]}/${m[3]}` : null;
    if (key !== pr) {
      pr = key;
      // A charge started on another pull request must never approve this one.
      clearTimeout(chargeTimer);
      chargeTimer = null;
      if (state !== 'working') setState(pr && approved.has(pr) ? 'done' : 'idle');
    }
    trigger = null;
    look();
  }
  setInterval(checkUrl, 400);
  for (const ev of ['turbo:load', 'turbo:render', 'popstate', 'pjax:end']) {
    window.addEventListener(ev, () => setTimeout(checkUrl, 0));
    document.addEventListener(ev, () => setTimeout(checkUrl, 0));
  }
  document.addEventListener('DOMContentLoaded', () => look());
  checkUrl();

  function findTrigger() {
    if (!trigger || !trigger.isConnected) trigger = document.querySelector(TRIGGER_SEL);
    return trigger;
  }

  // Looks for GitHub's review button a few times after a navigation (it renders after hydration).
  function look() {
    for (const t of lookTimers) clearTimeout(t);
    lookTimers = [];
    if (pr && settings.approveButton && !findTrigger()) {
      lookTimers = LOOK_AT.map((ms) =>
        setTimeout(() => {
          if (findTrigger()) {
            for (const t of lookTimers) clearTimeout(t);
            lookTimers = [];
          }
          render();
        }, ms)
      );
    }
    render();
  }

  // ---- the button ----
  function build() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'deslop-approve';
    b.setAttribute(OWN, '');
    b.style.setProperty('--dz-charge', `${CHARGE_MS}ms`);
    const label = document.createElement('span');
    label.className = 'deslop-approve-label';
    label.setAttribute('aria-live', 'polite');
    labelText = document.createTextNode('');
    label.appendChild(labelText);
    const meter = document.createElement('span');
    meter.className = 'deslop-approve-meter';
    b.append(globalThis.PRDeslopIcon.draw(BOLT, BOLT_COLORS, 16), label, meter);
    b.addEventListener('click', onClick);
    return b;
  }

  function render() {
    // Once in use, stay up while GitHub re-renders its header (switching tabs of the same PR).
    const show = !!(pr && settings.approveButton && (trigger || state !== 'idle'));
    const root = document.documentElement;
    if (!show) {
      if (btn && btn.isConnected) btn.remove();
      if (root.hasAttribute('data-deslop-approve')) root.removeAttribute('data-deslop-approve');
      return;
    }
    if (!document.body) return;
    if (!btn) btn = build();
    paint();
    if (!btn.isConnected) document.body.appendChild(btn);
    if (!root.hasAttribute('data-deslop-approve')) root.setAttribute('data-deslop-approve', '');
  }

  function paint() {
    if (!btn) return;
    btn.setAttribute('data-state', state);
    labelText.data = state === 'error' || state === 'info' ? message : LABELS[state];
    btn.title =
      state === 'idle'
        ? 'Approve this pull request (Degauss). It charges for a second first: click again to cancel.'
        : state === 'charging'
          ? 'Approving in a second: click to cancel'
          : state === 'error' || state === 'info'
            ? btn.dataset.detail || message
            : state === 'done'
              ? 'Approved from this tab'
              : '';
  }

  function setState(next, msg = '', detail = '') {
    state = next;
    message = msg;
    if (btn) btn.dataset.detail = detail;
    clearTimeout(messageTimer);
    if (next === 'error' || next === 'info') {
      messageTimer = setTimeout(() => {
        if (state === next) setState('idle');
      }, MESSAGE_MS);
    }
    render();
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();
    if (state === 'charging') {
      clearTimeout(chargeTimer);
      chargeTimer = null;
      setState('idle');
      return;
    }
    if (state !== 'idle' && state !== 'error' && state !== 'info') return;
    setState('charging');
    chargeTimer = setTimeout(() => {
      chargeTimer = null;
      run();
    }, CHARGE_MS);
  }

  async function run() {
    const key = pr;
    setState('working');
    try {
      const result = await approveViaDialog();
      if (result === 'draft') {
        setState('info', 'Check note', 'You have a note in GitHub’s review box, so Approve is selected and the box is left open for you to read and submit.');
      } else {
        if (key) approved.add(key);
        setState(pr === key ? 'done' : 'idle');
      }
    } catch (err) {
      setState('error', err.short || 'Failed', err.message);
      if (!err.short) console.warn('[Degauss]', err);
    }
  }

  // ---- driving GitHub's review dialog ----
  const fail = (short, detail) => Object.assign(new Error(detail), { short });

  function reviewDialog() {
    const title = document.getElementById(TITLE_ID);
    return title ? title.closest('[role="dialog"]') : null;
  }

  // Resolves with fn()'s first truthy value, checked every frame, or null after `ms`.
  function waitFor(fn, ms) {
    return new Promise((resolve) => {
      const end = performance.now() + ms;
      const tick = () => {
        const v = fn();
        if (v) return resolve(v);
        if (performance.now() > end) return resolve(null);
        requestAnimationFrame(tick);
      };
      tick();
    });
  }

  const hide = (d) => d.style.setProperty('opacity', '0', 'important');
  const reveal = (d) => d && d.style.removeProperty('opacity');

  // Clicks GitHub's review button and hides the dialog before it paints: a MutationObserver runs
  // before the next frame, so the dialog never flashes.
  function openHidden(t) {
    return new Promise((resolve) => {
      let done = false;
      let timer = null;
      const finish = (d) => {
        if (done) return;
        done = true;
        mo.disconnect();
        clearTimeout(timer);
        resolve(d);
      };
      const grab = () => {
        const d = reviewDialog();
        if (d) {
          hide(d);
          finish(d);
        }
      };
      const mo = new MutationObserver(grab);
      mo.observe(document.body, { childList: true, subtree: true });
      timer = setTimeout(() => finish(null), 3000);
      t.click();
      grab();
    });
  }

  function closeDialog(d) {
    const cancel = [...d.querySelectorAll('button')].find((b) => /^\s*cancel\s*$/i.test(b.textContent));
    if (cancel) cancel.click();
    else d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  function hint(radio) {
    const ids = (radio.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
    let text = ids.map((id) => document.getElementById(id)?.textContent || '').join(' ');
    if (!text.trim() && radio.labels && radio.labels[0]) text = radio.labels[0].textContent.replace(/^\s*approve/i, '');
    return text.replace(/\s+/g, ' ').trim();
  }

  function submitButton(d) {
    const buttons = [...d.querySelectorAll('button')];
    return (
      buttons.find((b) => /SubmitReviewButton/.test(b.className)) ||
      buttons.find((b) => b.getAttribute('data-variant') === 'primary' && /^\s*submit/i.test(b.textContent))
    );
  }

  async function approveViaDialog() {
    const t = findTrigger();
    if (!t) throw fail('Can’t review', 'GitHub’s review button isn’t on this page.');
    let d = reviewDialog();
    const wasOpen = !!d;
    if (!d) d = await openHidden(t);
    if (!d) throw fail('Can’t review', 'GitHub’s review dialog didn’t open.');

    const radio = d.querySelector('input[type="radio"][value="approve" i]');
    if (!radio || radio.disabled) {
      const why = radio ? hint(radio) : '';
      if (!wasOpen) closeDialog(d);
      throw fail('Can’t approve', why || 'GitHub doesn’t offer Approve on this pull request.');
    }
    if (!radio.checked) radio.click();

    const note = d.querySelector('textarea');
    if (note && note.value.trim()) {
      reveal(d);
      return 'draft';
    }

    const submit = await waitFor(() => {
      const b = submitButton(d);
      return b && !b.disabled && radio.checked ? b : null;
    }, 2000);
    if (!submit) {
      reveal(d);
      throw fail('Not sent', 'GitHub’s Submit button stayed disabled; the review box is open.');
    }
    submit.click();

    const alertText = () =>
      [...d.querySelectorAll('[role="alert"]')]
        .map((a) => a.textContent.trim())
        .filter(Boolean)
        .join(' ');
    const outcome = await waitFor(() => {
      if (!d.isConnected || !reviewDialog()) return 'closed';
      return alertText() ? 'alert' : null;
    }, 15000);
    if (outcome !== 'closed') {
      reveal(d);
      throw fail('Not sent', alertText() || 'GitHub’s review box is still open; check it.');
    }
    return 'approved';
  }
})();
