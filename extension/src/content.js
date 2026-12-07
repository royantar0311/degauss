// PR Deslop content script: hides test files on GitHub pull request "Files changed" pages.
//
// Works on both the classic server-rendered page and the new React page. Hiding is done with
// one injected stylesheet whose rules are keyed on stable ids (diff-<sha256(path)>, tree item ids)
// so it survives re-renders; a debounced MutationObserver keeps the rules, wrapper marks, summary
// banner, viewed counter and single-file-mode placeholder up to date.
(() => {
  'use strict';
  if (window.__prDeslopLoaded) return;
  window.__prDeslopLoaded = true;

  const { DEFAULT_SETTINGS, compileMatcher } = globalThis.PRDeslop;

  const FILES_PAGE_RE =
    /^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/(?:files|changes)(?:\/[0-9a-f]{7,40}(?:\.\.[0-9a-f]{7,40})?)?\/?$/i;
  const HEX64 = /^[0-9a-f]{64}$/;
  const COUNTER_RE = /(\d[\d,]*)\s*(?:\/|of)\s*(\d[\d,]*)\s*(?:files?\s+)?viewed/i;

  const OWN = 'data-deslop'; // marks elements we created
  const HIDE = 'data-deslop-hide'; // marks GitHub elements we hide (wrappers, empty directories)
  const GH_COUNTER = 'data-deslop-gh-counter'; // marks GitHub's viewed counter while ours replaces it

  const SECTION_SEL = '[role="region"][id^="diff-"], .file[id^="diff-"]';
  const TREE_SEL = 'ul[role="tree"][aria-label="File Tree"], file-tree ul[role="tree"], ul[role="tree"]';
  const DIFF_LIST_SEL = '[data-testid="progressive-diffs-list"], .js-diff-progressive-container, #files';
  const KNOWN_COUNTER_SEL = [
    '[class*="ViewedFileProgress-module__ProgressContainer"]',
    '[class*="ViewedFileProgress"]',
    '[class*="viewed-file-progress"]',
    '.js-reviewed-files-progress',
  ].join(', ');

  let settings = { ...DEFAULT_SETTINGS };
  let isTest = compileMatcher(settings.patterns);

  // ---- per-page state (reset when the path changes) ----
  let page = null; // { key, prKey }
  let revealed = false;
  let shaOf = new Map(); // path -> sha256 hex
  let pathOf = new Map(); // sha256 hex -> path (also holds hashes of header text candidates)
  let hashing = new Set();
  let known = []; // file paths in display order
  let viewedState = new Map(); // sha -> boolean, last seen viewed state
  let autoMarked = new Set();
  let lastShownSha = null;
  let lastNav = null; // { dir: 'prev'|'next', at }
  let skip = null; // { sha, section } the file we last auto-skipped away from
  let skipClicks = [];
  let counter = { textEl: null, widget: null, lastMiss: 0, observer: null };
  let lastStatus = { testCount: 0 };

  function resetPageState() {
    shaOf = new Map();
    pathOf = new Map();
    hashing = new Set();
    known = [];
    viewedState = new Map();
    autoMarked = new Set();
    lastShownSha = null;
    lastNav = null;
    skip = null;
    skipClicks = [];
    restoreCounter();
    counter = { textEl: null, widget: null, lastMiss: 0, observer: null };
    lastStatus = { testCount: 0 };
  }

  // ---- settings ----
  function applySettings(s) {
    settings = { ...DEFAULT_SETTINGS, ...s };
    isTest = compileMatcher(settings.patterns);
    schedule();
  }
  try {
    chrome.storage.sync.get(DEFAULT_SETTINGS, (s) => applySettings(s || {}));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      const next = { ...settings };
      for (const [k, v] of Object.entries(changes)) next[k] = v.newValue === undefined ? DEFAULT_SETTINGS[k] : v.newValue;
      applySettings(next);
    });
  } catch (e) {
    // storage unavailable (extension reloaded): keep defaults
  }

  // ---- page detection / soft navigation ----
  function pageInfo() {
    const m = FILES_PAGE_RE.exec(location.pathname);
    return m ? { key: location.pathname, prKey: `${m[1]}/${m[2]}/${m[3]}` } : null;
  }
  const revealKey = (prKey) => `pr-deslop:revealed:${prKey}`;
  function readRevealed(prKey) {
    try {
      return sessionStorage.getItem(revealKey(prKey)) === '1';
    } catch (e) {
      return false;
    }
  }
  function setRevealed(v) {
    revealed = !!v;
    if (page) {
      try {
        if (revealed) sessionStorage.setItem(revealKey(page.prKey), '1');
        else sessionStorage.removeItem(revealKey(page.prKey));
      } catch (e) {
        /* ignore */
      }
    }
    process();
  }

  function checkUrl() {
    const info = pageInfo();
    if ((info && info.key) === (page && page.key)) return;
    if (page) teardown();
    const samePr = info && page && info.prKey === page.prKey;
    page = info;
    resetPageState();
    if (page) {
      if (!samePr) revealed = readRevealed(page.prKey);
      schedule();
    }
  }
  setInterval(checkUrl, 400);
  for (const ev of ['turbo:load', 'turbo:render', 'popstate', 'pjax:end']) {
    window.addEventListener(ev, () => setTimeout(checkUrl, 0));
    document.addEventListener(ev, () => setTimeout(checkUrl, 0));
  }

  function teardown() {
    const style = document.getElementById('pr-deslop-style');
    if (style) style.textContent = '';
    for (const el of document.querySelectorAll(`[${OWN}]`)) if (el.id !== 'pr-deslop-style') el.remove();
    for (const el of document.querySelectorAll(`[${HIDE}]`)) el.removeAttribute(HIDE);
    restoreCounter();
  }

  // ---- scheduling ----
  let timer = null;
  function schedule(delay = 60) {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      process();
    }, delay);
  }
  const isOwnNode = (n) => n && n.nodeType === 1 && (n.hasAttribute(OWN) || !!(n.closest && n.closest(`[${OWN}]`)));
  const observer = new MutationObserver((muts) => {
    if (!page) return;
    for (const m of muts) {
      const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (isOwnNode(t)) continue;
      if (m.type === 'childList') {
        const nodes = [...m.addedNodes, ...m.removedNodes];
        if (nodes.length && nodes.every(isOwnNode)) continue;
      }
      schedule();
      return;
    }
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-pressed', 'aria-expanded', 'aria-disabled', 'disabled', 'hidden', 'data-file-user-viewed'],
  });
  document.addEventListener('change', (e) => {
    if (page && e.target && e.target.matches && e.target.matches('input[type="checkbox"]')) schedule();
  });

  // ---- paths & hashes ----
  function ensureHash(path) {
    if (!path || shaOf.has(path) || hashing.has(path)) return;
    hashing.add(path);
    const forPage = page;
    crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(path))
      .then((buf) => {
        if (page !== forPage) return;
        const hex = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
        hashing.delete(path);
        shaOf.set(path, hex);
        if (!pathOf.has(hex)) pathOf.set(hex, path);
        schedule();
      })
      .catch(() => hashing.delete(path));
  }

  const sectionSha = (el) => {
    const h = el.id.slice(5);
    return HEX64.test(h) ? h : null;
  };
  function fileSections() {
    return [...document.querySelectorAll(SECTION_SEL)].filter((el) => sectionSha(el) && !isOwnNode(el));
  }

  function findTree() {
    for (const t of document.querySelectorAll(TREE_SEL)) if (!isOwnNode(t)) return t;
    return null;
  }

  function treeItemPath(li) {
    const type = li.getAttribute('data-tree-entry-type');
    if (type === 'directory') return null;
    if (type === 'file') {
      const t = li.querySelector('[data-filterable-item-text]');
      if (t) return t.textContent.trim();
    }
    if (li.hasAttribute('aria-expanded')) return null; // directory (new page)
    const id = li.id;
    if (id && !id.startsWith('file-tree-item-')) return id;
    return null;
  }

  // Strings in a diff header that might be the file's path. Each is hashed; a hash that equals the
  // section's diff-<sha> id proves the path, so display-only text is harmless.
  function headerCandidates(section) {
    const scope = wrapperOf(section) || section;
    const out = new Set();
    const add = (s) => {
      if (!s) return;
      s = s.replace(/[‎‏​]/g, '').trim();
      if (!s || s.length > 400) return;
      out.add(s);
      for (const part of s.split(/\s+(?:→|->)\s+/)) out.add(part.trim());
    };
    const labelled = section.getAttribute('aria-labelledby');
    if (labelled) for (const id of labelled.split(/\s+/)) add(document.getElementById(id)?.textContent);
    const header = scope.querySelector('[data-diff-header-wrapper], [class*="DiffFileHeader"], [class*="diff-file-header"], .file-header') || scope;
    for (const el of header.querySelectorAll('[title], a, h3, h4, code, [data-path], clipboard-copy[value]')) {
      add(el.getAttribute('title'));
      add(el.getAttribute('data-path'));
      add(el.getAttribute('value'));
      if (el.childElementCount < 4) add(el.textContent);
      if (out.size > 40) break;
    }
    return out;
  }

  function collectFiles() {
    const ordered = [];
    const seen = new Set();
    const push = (p) => {
      if (p && !seen.has(p)) {
        seen.add(p);
        ordered.push(p);
        ensureHash(p);
      }
    };
    const tree = findTree();
    if (tree) for (const li of tree.querySelectorAll('li[role="treeitem"]')) push(treeItemPath(li));

    for (const el of document.querySelectorAll('copilot-diff-entry[data-file-path], .file[data-tagsearch-path]')) {
      push(el.getAttribute('data-file-path') || el.getAttribute('data-tagsearch-path'));
    }
    for (const section of fileSections()) {
      const h = sectionSha(section);
      const p = pathOf.get(h);
      if (p && shaOf.get(p) === h) push(p);
      else for (const c of headerCandidates(section)) ensureHash(c);
    }
    // Keep files seen earlier that are not rendered right now (single file mode, virtualized lists).
    for (const p of known) if (!seen.has(p)) ordered.push(p);
    known = ordered;
    return known;
  }

  // The element wrapping one file section, if it holds only that file and is safe to hide with it.
  function wrapperOf(section) {
    const p = section.parentElement;
    if (!p || p === document.body || p.matches(DIFF_LIST_SEL) || p.matches('main')) return null;
    if (p.tagName === 'COPILOT-DIFF-ENTRY') return p;
    if (p.querySelectorAll(SECTION_SEL).length !== 1) return null;
    const cls = p.getAttribute('class') || '';
    if (p.childElementCount === 1 || /diff-?entry/i.test(cls)) return p;
    return null;
  }

  // ---- viewed state ----
  function viewedControl(section) {
    const scope = wrapperOf(section) || section;
    const cb = scope.querySelector('input.js-reviewed-checkbox');
    if (cb) return { el: cb, viewed: cb.checked };
    for (const b of scope.querySelectorAll('button[aria-pressed]')) {
      const label = `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`;
      if (/viewed/i.test(label)) return { el: b, viewed: b.getAttribute('aria-pressed') === 'true' };
    }
    if (section.hasAttribute('data-file-user-viewed')) return { el: null, viewed: true };
    return null;
  }

  // ---- styles ----
  const cssStr = (s) => '"' + s.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ') + '"';
  function ensureStyle() {
    let style = document.getElementById('pr-deslop-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'pr-deslop-style';
      style.setAttribute(OWN, '');
      (document.head || document.documentElement).appendChild(style);
    }
    return style;
  }
  function buildCss(testPaths, dirPaths) {
    const rules = [`[${HIDE}], [${GH_COUNTER}] { display: none !important; }`];
    for (const p of testPaths) {
      const h = shaOf.get(p);
      const sels = [`li[role="treeitem"][id=${cssStr(p)}]`, `copilot-diff-entry[data-file-path=${cssStr(p)}]`];
      if (h) sels.push(`#diff-${h}`, `#file-tree-item-diff-${h}`);
      rules.push(`${sels.join(', ')} { display: none !important; }`);
      if (h) rules.push(`[class*="diffEntry"]:has(> #diff-${h}) { display: none !important; }`);
    }
    for (const d of dirPaths) rules.push(`li[role="treeitem"][id=${cssStr(d)}] { display: none !important; }`);
    return rules.join('\n');
  }

  // ---- main pass ----
  function process() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!page) return;
    try {
      run();
    } catch (e) {
      console.warn('[PR Deslop]', e);
    }
  }

  function run() {
    const files = collectFiles();
    const tests = files.filter((p) => isTest(p));
    const testSet = new Set(tests);
    const hiding = settings.enabled && !revealed;
    lastStatus = { testCount: tests.length };

    // Directories whose files are all tests.
    const hideEls = new Set();
    const dirPaths = [];
    const tree = findTree();
    if (hiding && tree) {
      for (const li of tree.querySelectorAll('li[role="treeitem"]')) {
        if (li.getAttribute('data-tree-entry-type') === 'directory') {
          const leaves = [...li.querySelectorAll('li[data-tree-entry-type="file"]')].map(treeItemPath);
          if (leaves.length && leaves.every((p) => p && testSet.has(p))) hideEls.add(li);
        } else if (li.hasAttribute('aria-expanded') && li.id) {
          const prefix = li.id + '/';
          const inside = files.filter((p) => p.startsWith(prefix));
          if (inside.length && inside.every((p) => testSet.has(p))) dirPaths.push(li.id);
        }
      }
    }

    const style = ensureStyle();
    const css = buildCss(hiding ? tests : [], dirPaths);
    if (style.textContent !== css) style.textContent = css;

    // Wrappers around hidden diffs, plus viewed bookkeeping.
    const sections = fileSections();
    for (const s of sections) {
      const h = sectionSha(s);
      const p = pathOf.get(h);
      if (!p || !testSet.has(p)) continue;
      const vc = viewedControl(s);
      if (vc) viewedState.set(h, vc.viewed);
      if (!hiding) continue;
      const w = wrapperOf(s);
      if (w && w.tagName !== 'COPILOT-DIFF-ENTRY') hideEls.add(w);
      if (settings.autoMarkViewed && vc && vc.el && vc.viewed === false && !autoMarked.has(h)) {
        autoMarked.add(h);
        vc.el.click();
        viewedState.set(h, true); // GitHub's count moves at once; the next pass re-reads the real state
      }
    }
    for (const el of document.querySelectorAll(`[${HIDE}]`)) if (!hideEls.has(el)) el.removeAttribute(HIDE);
    for (const el of hideEls) if (!el.hasAttribute(HIDE)) el.setAttribute(HIDE, '');

    updateBanner(tests.length, tree);
    updateCounter(tests, hiding);
    updateSingleFile(sections, testSet, hiding);
  }

  // ---- summary banner ----
  function el(tag, attrs, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'onclick') e.addEventListener('click', v);
      else e.setAttribute(k, v);
    }
    for (const c of children) e.append(c);
    return e;
  }
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const broom = (size) => globalThis.PRDeslopBroom.svg(size, document);

  function updateBanner(testCount, tree) {
    let banner = document.querySelector('.deslop-banner');
    if (!settings.enabled || testCount === 0) {
      if (banner) banner.remove();
      return;
    }
    if (!banner) {
      banner = el(
        'div',
        { class: 'deslop-banner', [OWN]: '', role: 'status' },
        broom(16),
        el('span', { class: 'deslop-banner-text' }),
        el('span', { class: 'deslop-sep', 'aria-hidden': 'true' }, '·'),
        el('button', { type: 'button', class: 'deslop-toggle', onclick: () => setRevealed(!revealed) })
      );
    }
    const text = `${plural(testCount, 'test file')} ${revealed ? 'shown' : 'hidden'}`;
    const t = banner.querySelector('.deslop-banner-text');
    if (t.textContent !== text) t.textContent = text;
    const b = banner.querySelector('.deslop-toggle');
    const label = revealed ? 'Hide' : 'Show';
    if (b.textContent !== label) b.textContent = label;
    if (banner.classList.contains('deslop-revealed') !== revealed) banner.classList.toggle('deslop-revealed', revealed);

    const treeVisible = tree && tree.getClientRects().length > 0;
    if (treeVisible) {
      banner.classList.remove('deslop-floating');
      placeBanner(banner, tree);
    } else if (document.body) {
      banner.classList.remove('deslop-sticky');
      banner.classList.add('deslop-floating');
      if (banner.parentElement !== document.body) document.body.appendChild(banner);
    }
  }

  // The summary goes just above the element that scrolls the file tree, so it does not scroll away
  // with the files. When that scroller is itself the sticky sidebar (classic page: it also holds the
  // filter box), or putting a new child next to it could upset its parent's layout, the summary
  // stays right above the tree and pins itself to the top of the scroller instead.
  function scrollerOf(tree) {
    for (let e = tree.parentElement, i = 0; e && i < 8; e = e.parentElement, i++) {
      if (e === document.body || e === document.documentElement || e.tagName === 'MAIN') return null;
      const oy = getComputedStyle(e).overflowY;
      if (oy === 'auto' || oy === 'scroll' || oy === 'overlay') return e;
    }
    return null;
  }
  function placeBanner(banner, tree) {
    const scroller = scrollerOf(tree);
    if (scroller && scroller.parentElement) {
      const pos = getComputedStyle(scroller).position;
      const parent = getComputedStyle(scroller.parentElement);
      const stacks =
        parent.display === 'block' ||
        parent.display === 'flow-root' ||
        (/flex/.test(parent.display) && parent.flexDirection.startsWith('column'));
      if (pos !== 'sticky' && pos !== 'fixed' && stacks) {
        if (banner.classList.contains('deslop-sticky')) banner.classList.remove('deslop-sticky');
        if (banner.nextElementSibling !== scroller) scroller.parentElement.insertBefore(banner, scroller);
        return;
      }
    }
    if (!banner.classList.contains('deslop-sticky')) banner.classList.add('deslop-sticky');
    if (banner.nextElementSibling !== tree) tree.parentElement.insertBefore(banner, tree);
  }

  // ---- viewed counter ----
  function findCounter() {
    const SKIP = `${SECTION_SEL}, ${DIFF_LIST_SEL}, .comment-body, .markdown-body, textarea, script, style, template, ul[role="tree"], [${OWN}]`;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        if (n.nodeType === 1) return n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
        return /viewed/i.test(n.data) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    let textEl = null;
    for (let n = walker.nextNode(); n && !textEl; n = walker.nextNode()) {
      let e = n.parentElement;
      for (let i = 0; e && i < 4; i++, e = e.parentElement) {
        const t = e.textContent;
        if (t.length > 120) break;
        if (COUNTER_RE.test(t)) {
          textEl = e;
          break;
        }
      }
    }
    if (!textEl) return null;

    // The widget to hide: the known progress container, or the text element grown to include
    // text-less siblings (progress bars) without swallowing other controls.
    let widget = textEl;
    const known = textEl.parentElement && textEl.parentElement.querySelector(KNOWN_COUNTER_SEL);
    const srOnly = textEl.matches('.sr-only, .visually-hidden, [class*="VisuallyHidden"]');
    if (known && known !== textEl && !known.contains(textEl)) widget = textEl.parentElement;
    else if (srOnly && textEl.parentElement) widget = textEl.parentElement;
    const ctlCount = (e) => e.querySelectorAll('button, a, input, select, summary, details').length;
    for (let i = 0; i < 3; i++) {
      const p = widget.parentElement;
      if (!p || p === document.body) break;
      if (p.textContent.trim().length > widget.textContent.trim().length + 3) break;
      if (ctlCount(p) > ctlCount(widget) || p.childElementCount > 4) break;
      widget = p;
    }
    return { textEl, widget };
  }

  function restoreCounter() {
    for (const e of document.querySelectorAll(`[${GH_COUNTER}]`)) e.removeAttribute(GH_COUNTER);
    for (const e of document.querySelectorAll('.deslop-counter')) e.remove();
    if (counter.observer) counter.observer.disconnect();
    counter.observer = null;
  }

  function updateCounter(tests, hiding) {
    if (!hiding || !settings.replaceViewedCounter || tests.length === 0) {
      if (counter.widget || document.querySelector('.deslop-counter')) {
        restoreCounter();
        counter.widget = counter.textEl = null;
      }
      return;
    }
    if (!counter.textEl || !counter.textEl.isConnected || !counter.widget.isConnected) {
      // Search right away when GitHub re-rendered its counter; after a search that found nothing,
      // wait a second before walking the page again.
      const now = Date.now();
      if (now - counter.lastMiss < 1000) {
        setTimeout(() => schedule(), 1000);
        return;
      }
      restoreCounter();
      const found = document.body && findCounter();
      if (!found) {
        counter.lastMiss = now;
        return;
      }
      counter.textEl = found.textEl;
      counter.widget = found.widget;
      counter.observer = new MutationObserver(() => schedule());
      counter.observer.observe(found.widget, { childList: true, subtree: true, characterData: true });
    }
    const m = COUNTER_RE.exec(counter.textEl.textContent);
    if (!m) return;
    const ghViewed = parseInt(m[1].replace(/,/g, ''), 10);
    const ghTotal = parseInt(m[2].replace(/,/g, ''), 10);
    let viewedTests = 0;
    for (const p of tests) if (viewedState.get(shaOf.get(p)) === true) viewedTests++;
    const total = Math.max(0, ghTotal - tests.length);
    const viewed = Math.min(total, Math.max(0, ghViewed - viewedTests));

    let ours = counter.widget.nextElementSibling;
    if (!ours || !ours.classList.contains('deslop-counter')) {
      for (const e of document.querySelectorAll('.deslop-counter')) e.remove();
      ours = el(
        'span',
        { class: 'deslop-counter', [OWN]: '' },
        el('span', { class: 'deslop-counter-bar', 'aria-hidden': 'true' }, el('span', { class: 'deslop-counter-fill' })),
        el('span', { class: 'deslop-counter-text' }),
        el('span', { class: 'deslop-sep' }, ' · '),
        el('span', { class: 'deslop-counter-tests' })
      );
      counter.widget.insertAdjacentElement('afterend', ours);
    }
    if (!counter.widget.hasAttribute(GH_COUNTER)) counter.widget.setAttribute(GH_COUNTER, '');
    const title = `GitHub's count, including test files: ${ghViewed} / ${ghTotal} files viewed`;
    if (ours.title !== title) ours.title = title;
    const text = `${viewed} / ${total} files viewed`;
    const t = ours.querySelector('.deslop-counter-text');
    if (t.textContent !== text) t.textContent = text;
    const extra = `${plural(tests.length, 'test')} hidden`;
    const x = ours.querySelector('.deslop-counter-tests');
    if (x.textContent !== extra) x.textContent = extra;
    const width = `${total ? Math.round((viewed / total) * 100) : 100}%`;
    const fill = ours.querySelector('.deslop-counter-fill');
    if (fill.style.width !== width) fill.style.width = width;
    ours.classList.toggle('deslop-counter-done', total > 0 && viewed === total);
  }

  // ---- single file mode ----
  function labelOf(b) {
    const parts = [b.getAttribute('aria-label'), b.getAttribute('title')];
    for (const attr of ['aria-labelledby', 'aria-describedby']) {
      const ids = b.getAttribute(attr);
      if (ids) for (const id of ids.split(/\s+/)) parts.push(document.getElementById(id)?.textContent);
    }
    parts.push(b.textContent);
    return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  }
  const PREV_RE = /\bprev(?:ious)?\s+file\b/i;
  const NEXT_RE = /\bnext\s+file\b/i;
  function navDirOf(b) {
    const l = labelOf(b);
    if (!l || l.length > 80) return null;
    if (PREV_RE.test(l)) return 'prev';
    if (NEXT_RE.test(l)) return 'next';
    return null;
  }
  function findNavButtons() {
    const nav = { prev: null, next: null };
    for (const b of document.querySelectorAll('button, [role="button"]')) {
      if (b.closest(`[${OWN}], ${SECTION_SEL}, ul[role="tree"]`)) continue;
      const d = navDirOf(b);
      if (d && !nav[d]) nav[d] = b;
      if (nav.prev && nav.next) break;
    }
    return nav;
  }
  const isDisabled = (b) => b.disabled || b.getAttribute('aria-disabled') === 'true';

  document.addEventListener(
    'click',
    (e) => {
      if (!page || !e.isTrusted) return;
      const b = e.target && e.target.closest && e.target.closest('button, [role="button"]');
      if (!b || isOwnNode(b)) return;
      const d = navDirOf(b);
      if (d) {
        lastNav = { dir: d, at: Date.now() };
        skip = null; // the user moved on: a test file reached from here may be skipped again
      }
    },
    true
  );

  function removePlaceholder() {
    for (const e of document.querySelectorAll('.deslop-placeholder')) e.remove();
  }

  function clickNav(dir) {
    const b = findNavButtons()[dir];
    if (!b || isDisabled(b)) return false;
    lastNav = { dir, at: Date.now() };
    b.click();
    return true;
  }

  function updateSingleFile(sections, testSet, hiding) {
    if (!hiding || sections.length !== 1) {
      removePlaceholder();
      return;
    }
    const section = sections[0];
    const h = sectionSha(section);
    const path = pathOf.get(h);
    const nav = findNavButtons();
    const singleMode = !!(nav.prev || nav.next) || known.length > 1;
    if (!singleMode || !path || !testSet.has(path)) {
      if (singleMode && path) {
        lastShownSha = h;
        skip = null;
      }
      removePlaceholder();
      return;
    }

    // Landed on a hidden test file: work out the direction of travel.
    const now = Date.now();
    let dir = 'next';
    if (lastNav && now - lastNav.at < 5000) dir = lastNav.dir;
    else if (lastShownSha) {
      const from = known.indexOf(pathOf.get(lastShownSha));
      const to = known.indexOf(path);
      if (from >= 0 && to >= 0 && to < from) dir = 'prev';
    }
    const canGo = (d) => nav[d] && !isDisabled(nav[d]);

    renderPlaceholder(section, path, canGo('prev'), canGo('next'));

    if (settings.singleFileMode !== 'skip' || !canGo(dir)) return;
    // Already clicked away from this very file and it is still here: leave the placeholder up.
    if (skip && skip.sha === h && skip.section === section) return;
    skipClicks = skipClicks.filter((t) => now - t < 10000);
    if (skipClicks.length >= 150) return; // runaway guard
    skipClicks.push(now);
    skip = { sha: h, section };
    clickNav(dir);
  }

  function renderPlaceholder(section, path, canPrev, canNext) {
    const anchor = wrapperOf(section) || section;
    let ph = document.querySelector('.deslop-placeholder');
    const sig = `${path}|${canPrev}|${canNext}`;
    if (!ph || ph.dataset.sig !== sig) {
      if (ph) ph.remove();
      ph = el(
        'div',
        { class: 'deslop-placeholder', [OWN]: '', 'data-sig': sig },
        broom(48),
        el('div', { class: 'deslop-placeholder-title' }, 'Test file hidden'),
        el('code', { class: 'deslop-placeholder-path' }, path),
        el(
          'div',
          { class: 'deslop-placeholder-actions' },
          el('button', { type: 'button', class: 'deslop-btn deslop-btn-primary', onclick: () => setRevealed(true) }, 'Show test files'),
          ...(canPrev ? [el('button', { type: 'button', class: 'deslop-btn', onclick: () => clickNav('prev') }, '← Skip to previous')] : []),
          ...(canNext ? [el('button', { type: 'button', class: 'deslop-btn', onclick: () => clickNav('next') }, 'Skip to next →')] : [])
        ),
        el('div', { class: 'deslop-placeholder-hint' }, 'Swept aside by PR Deslop')
      );
    }
    if (anchor.parentElement && ph.nextElementSibling !== anchor) anchor.parentElement.insertBefore(ph, anchor);
  }

  // ---- popup messages ----
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string' || !msg.type.startsWith('pr-deslop:')) return;
    if (msg.type === 'pr-deslop:set-revealed') setRevealed(msg.revealed);
    else if (page) process();
    sendResponse({
      onFilesPage: !!page,
      enabled: settings.enabled,
      revealed,
      testCount: page ? lastStatus.testCount : 0,
    });
  });

  checkUrl();
})();
