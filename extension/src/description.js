// Degauss: a retro collapse bar for long pull request descriptions (Conversation / Overview tab).
//
// The bar goes right above the description's markdown. Collapsing clamps the description to a
// short faded preview; the choice is remembered per pull request. While you read deep inside a long
// expanded description, a floating "Collapse description" button saves the scroll back up.
(() => {
  'use strict';
  if (window.__prDeslopDescLoaded) return;
  window.__prDeslopDescLoaded = true;

  const { DEFAULT_SETTINGS } = globalThis.PRDeslop;
  const PR_PAGE_RE = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/(?:overview|conversation))?\/?$/i;
  const OWN = 'data-deslop';
  const COLLAPSED = 'data-deslop-collapsed';
  const MIN_HEIGHT = 400; // px of description before the bar is worth it
  const BODY_SELECTORS = [
    '[id^="pullrequest-"] .js-comment-body', // classic Conversation tab
    '.js-command-palette-pull-body .js-comment-body',
    '[data-testid="issue-body"] [data-testid="markdown-body"]', // React (issue-style body)
    '#issue-body-viewer [data-testid="markdown-body"]',
    '[data-testid*="pull-request-body" i] .markdown-body',
    '[data-testid*="description" i] .markdown-body',
  ];

  let settings = { ...DEFAULT_SETTINGS };
  let page = null; // { key, prKey }
  let collapsed = null; // remembered choice for this PR, or null for the default
  let attached = null; // { body, bar }

  try {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (s) => {
      settings = { ...DEFAULT_SETTINGS, ...s };
      schedule();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      for (const [k, v] of Object.entries(changes)) settings[k] = v.newValue === undefined ? DEFAULT_SETTINGS[k] : v.newValue;
      schedule();
    });
  } catch (e) {
    /* extension reloaded: keep defaults */
  }

  const storeKey = (prKey) => `pr-deslop:desc:${prKey}`;
  function loadRemembered(prKey) {
    collapsed = null;
    try {
      chrome.storage.local.get(storeKey(prKey), (r) => {
        if (!page || page.prKey !== prKey) return;
        const v = r && r[storeKey(prKey)];
        if (v === 'collapsed' || v === 'expanded') collapsed = v === 'collapsed';
        schedule();
      });
    } catch (e) {
      /* ignore */
    }
  }
  function remember(value) {
    collapsed = value;
    if (!page) return;
    try {
      chrome.storage.local.set({ [storeKey(page.prKey)]: value ? 'collapsed' : 'expanded' });
    } catch (e) {
      /* ignore */
    }
  }

  // ---- page tracking ----
  function checkUrl() {
    const m = PR_PAGE_RE.exec(location.pathname);
    const info = m ? { key: location.pathname, prKey: `${m[1]}/${m[2]}/${m[3]}` } : null;
    if ((info && info.key) === (page && page.key)) return;
    detach();
    const samePr = info && page && info.prKey === page.prKey;
    page = info;
    watchPage(!!page);
    if (page && !samePr) loadRemembered(page.prKey);
    if (page) schedule();
  }
  setInterval(checkUrl, 400);
  for (const ev of ['turbo:load', 'turbo:render', 'popstate', 'pjax:end']) {
    window.addEventListener(ev, () => setTimeout(checkUrl, 0));
    document.addEventListener(ev, () => setTimeout(checkUrl, 0));
  }

  let timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      try {
        run();
      } catch (e) {
        console.warn('[Degauss]', e);
      }
    }, 80);
  }
  const isOwn = (n) => n && n.nodeType === 1 && !!(n.closest && n.closest(`[${OWN}]`));
  // Only watch while on a pull request's Conversation / Overview tab (see checkUrl).
  const observer = new MutationObserver((muts) => {
    if (!page) return;
    for (const m of muts) {
      if (isOwn(m.target.nodeType === 1 ? m.target : m.target.parentElement)) continue;
      const nodes = [...m.addedNodes, ...m.removedNodes];
      if (nodes.length && nodes.every(isOwn)) continue;
      schedule();
      return;
    }
  });
  let observing = false;
  function watchPage(on) {
    if (on === observing) return;
    observing = on;
    if (on) observer.observe(document.documentElement, { childList: true, subtree: true });
    else observer.disconnect();
  }

  // ---- finding the description ----
  const outermostMarkdown = (root) => {
    for (const el of root.querySelectorAll('.markdown-body')) {
      if (!isOwn(el) && !el.parentElement.closest('.markdown-body')) return el;
    }
    return null;
  };
  function findBody() {
    // New React page: <section aria-labelledby="…"> whose label reads "Description".
    for (const section of document.querySelectorAll('section[aria-labelledby]')) {
      const label = section
        .getAttribute('aria-labelledby')
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent || '')
        .join(' ')
        .trim();
      if (/^description$/i.test(label)) {
        const md = outermostMarkdown(section);
        if (md) return md;
      }
    }
    for (const sel of BODY_SELECTORS) {
      const el = document.querySelector(sel);
      if (el && !isOwn(el)) return el;
    }
    // Fallback: the first top-level markdown body in the main column, outside file diffs.
    // (The new page wraps everything in #diff-comparison-viewer-container, so only exclude
    // real file diffs, whose ids are diff-<64 hex>.)
    const main = document.querySelector('main') || document.body;
    if (!main) return null;
    for (const el of main.querySelectorAll('.markdown-body')) {
      if (isOwn(el) || el.parentElement.closest('.markdown-body')) continue;
      if (el.closest('[role="region"][id^="diff-"], .file[id^="diff-"], .js-diff-progressive-container, form, [role="dialog"]')) continue;
      return el;
    }
    return null;
  }

  // ---- UI ----
  function el(tag, attrs, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'onclick') e.addEventListener('click', v);
      else e.setAttribute(k, v);
    }
    for (const c of children) e.append(c);
    return e;
  }

  function makeBar() {
    return el(
      'div',
      { class: 'deslop-desc-bar', [OWN]: '' },
      el(
        'button',
        { type: 'button', class: 'deslop-desc-toggle', 'aria-expanded': 'true', onclick: () => setCollapsed(!isCollapsed(), true) },
        el('span', { class: 'deslop-desc-chevron', 'aria-hidden': 'true' }),
        el('span', { class: 'deslop-desc-label' }, 'Description'),
        el('span', { class: 'deslop-desc-meta' }),
        el('span', { class: 'deslop-desc-action' })
      )
    );
  }

  let floater = null;
  function ensureFloater() {
    if (floater && floater.isConnected) return floater;
    floater = el(
      'button',
      { type: 'button', class: 'deslop-desc-float', [OWN]: '', hidden: '', onclick: () => setCollapsed(true, true) },
      el('span', { 'aria-hidden': 'true' }, '▲'),
      ' Collapse description'
    );
    document.body.appendChild(floater);
    return floater;
  }

  const isCollapsed = () => (collapsed === null ? !!settings.descriptionStartCollapsed : collapsed);

  function setCollapsed(value, fromUser) {
    if (fromUser) remember(value);
    else collapsed = value;
    render();
    if (fromUser && value && attached) {
      const r = attached.bar.getBoundingClientRect();
      if (r.top < 0 || r.bottom > window.innerHeight) attached.bar.scrollIntoView({ block: 'center' });
    }
  }

  function detach() {
    if (attached) {
      attached.body.removeAttribute(COLLAPSED);
      attached.bar.remove();
    }
    attached = null;
    if (floater) floater.hidden = true;
  }

  function words(text) {
    const n = (text.match(/\S+/g) || []).length;
    return `${n.toLocaleString('en-US')} word${n === 1 ? '' : 's'}`;
  }

  function run() {
    if (!page || !settings.descriptionAccordion) {
      detach();
      return;
    }
    const body = findBody();
    if (!body) {
      detach();
      return;
    }
    if (attached && attached.body !== body) detach();
    if (!attached) {
      // Only long descriptions get a bar (scrollHeight ignores our own clamp).
      if (body.scrollHeight < MIN_HEIGHT) return;
      attached = { body, bar: makeBar() };
    }
    if (attached.bar.nextElementSibling !== body) body.parentElement.insertBefore(attached.bar, body);
    render();
  }

  function render() {
    if (!attached) return;
    const { body, bar } = attached;
    const c = isCollapsed();
    if (body.hasAttribute(COLLAPSED) !== c) body.toggleAttribute(COLLAPSED, c);
    bar.classList.toggle('deslop-desc-collapsed', c);
    const btn = bar.querySelector('.deslop-desc-toggle');
    if (btn.getAttribute('aria-expanded') !== String(!c)) btn.setAttribute('aria-expanded', String(!c));
    const set = (sel, text) => {
      const n = bar.querySelector(sel);
      if (n.textContent !== text) n.textContent = text;
    };
    set('.deslop-desc-chevron', c ? '▶' : '▼');
    set('.deslop-desc-meta', words(body.textContent));
    set('.deslop-desc-action', c ? 'Expand' : 'Collapse');
    updateFloater();
  }

  // Floating collapse button while reading deep inside an expanded description.
  function updateFloater() {
    const show = (() => {
      if (!attached || isCollapsed()) return false;
      const bar = attached.bar.getBoundingClientRect();
      const body = attached.body.getBoundingClientRect();
      return bar.bottom < 0 && body.bottom > 120;
    })();
    if (!show) {
      if (floater && !floater.hidden) floater.hidden = true;
      return;
    }
    const f = ensureFloater();
    if (f.hidden) f.hidden = false;
  }
  let raf = 0;
  const onScroll = () => {
    if (raf || !attached) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      updateFloater();
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });

  // A click on the faded preview expands it (instead of following a half-hidden link).
  document.addEventListener(
    'click',
    (e) => {
      if (!attached || !isCollapsed()) return;
      if (!attached.body.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      setCollapsed(false, true);
    },
    true
  );

  checkUrl();
})();
