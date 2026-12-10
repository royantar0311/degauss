// Degauss content script: hides test files on GitHub pull request "Files changed" pages.
//
// Works on both the classic server-rendered page and the new React page. Hiding is done with
// one injected stylesheet whose rules are keyed on stable ids (diff-<sha256(path)>, tree item ids)
// so it survives re-renders; a debounced MutationObserver keeps the rules, wrapper marks, summary
// banner, viewed counter and single-file-mode placeholder up to date.
//
// Speed matters: a big pull request is 100k+ elements and GitHub mutates it constantly while it
// loads. So a pass never searches the whole page if it can help it: the file tree and the diff
// sections are cached (sections are picked out of the MutationObserver's added nodes), per-element
// facts are kept in WeakMaps, and layout reads wait for an animation frame. bench/ measures it.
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
  // Path hashes never change, so they are kept across pages (no flash of tests after soft navigation).
  const shaOf = new Map(); // path -> sha256 hex
  const pathOf = new Map(); // sha256 hex -> path (also holds hashes of header text candidates)
  const hashing = new Set();
  let known = []; // file paths in display order
  let onPage = new Set(); // paths GitHub shows right now: rows in the tree, rendered diffs
  let viewedState = new Map(); // sha -> boolean, last seen viewed state
  let autoMarked = new Set();
  let lastShownSha = null;
  let lastNav = null; // { dir: 'prev'|'next', at }
  let skip = null; // { sha, section } the file we last auto-skipped away from
  let skipClicks = [];
  let counter = { textEl: null, widget: null, ours: null, lastMiss: 0, missDelay: 1000, observer: null, retry: 0 };
  let lastStatus = { testCount: 0 };

  // Caches, so a pass touches only what it needs.
  let treeEl = null; // the file tree, re-found when GitHub replaces it
  let treeObserver = null; // marks the tree dirty when GitHub changes it
  let treeDirty = true;
  const EMPTY_TREE = { paths: [], dirIds: [], classicFiles: [] };
  let treeInfo = EMPTY_TREE; // what the last walk of the tree found
  const sections = new Set(); // diff sections on this page, fed by the MutationObserver
  let lastFullScan = 0; // the safety-net full scan for sections, at most every 2 s
  const elSha = new WeakMap(); // section -> { id, sha }
  const elWrapper = new WeakMap(); // section -> { parent, wrapper }
  const elViewed = new WeakMap(); // section -> { el, at } its Viewed control (el null: none found at `at`)
  const headerTried = new WeakMap(); // section -> when we last hashed its header text
  const hidden = new Set(); // GitHub elements we marked with HIDE
  const testCache = new Map(); // path -> matches the patterns (cleared when they change)
  let wrapperClass = null; // the React diff entry wrapper's class, learnt from the page
  let bannerEl = null;
  let placeholderEl = null;

  function resetPageState() {
    known = [];
    onPage = new Set();
    viewedState = new Map();
    autoMarked = new Set();
    lastShownSha = null;
    lastNav = null;
    skip = null;
    skipClicks = [];
    restoreCounter();
    if (counter.retry) clearTimeout(counter.retry);
    counter = { textEl: null, widget: null, ours: null, lastMiss: 0, missDelay: 1000, observer: null, retry: 0 };
    lastStatus = { testCount: 0 };
    sections.clear();
    lastFullScan = 0;
    treeDirty = true;
    treeMissAt = -1e9;
    hidden.clear();
    bannerEl = null;
    placeholderEl = null;
  }

  // ---- settings ----
  function applySettings(s) {
    settings = { ...DEFAULT_SETTINGS, ...s };
    isTest = compileMatcher(settings.patterns);
    testCache.clear();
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
    watchPage(!!page);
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
    hidden.clear();
    bannerEl = placeholderEl = null;
    restoreCounter(true);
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
  // The observer sees every batch of DOM changes, including every element while GitHub's HTML is
  // parsed, so each record must be cheap. Changes inside our own elements (summary text, the
  // stylesheet, the counter) all happen during a pass, and process() takes those records off the
  // queue right after it, so the observer never has to ask whether a change is ours. An added or
  // removed node is ours only if it carries our attribute itself.
  const isOwnRoot = (n) => n.nodeType === 1 && n.hasAttribute(OWN);
  function handleRecords(muts, own) {
    let relevant = false;
    for (const m of muts) {
      const t = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (own && t && own.some((r) => r === t || r.contains(t))) continue;
      if (m.type === 'childList') {
        let foreign = false;
        for (const n of m.addedNodes) {
          if (isOwnRoot(n)) continue;
          foreign = true;
          if (n.nodeType === 1) addSections(n);
        }
        if (!foreign) for (const n of m.removedNodes) if (!isOwnRoot(n)) foreign = true;
        if (!foreign) continue;
      } else if (m.attributeName === 'id' && t) {
        addSections(t);
      }
      relevant = true;
    }
    return relevant;
  }
  const observer = new MutationObserver((muts) => {
    if (page && handleRecords(muts, null)) schedule();
  });
  // Only watch while on a Files changed page: elsewhere Chrome would still build a record for every
  // DOM change on the page. (The first pass on a page does a full scan, so nothing is missed.)
  const OBSERVE = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-pressed', 'aria-expanded', 'aria-disabled', 'disabled', 'hidden', 'data-file-user-viewed', 'id'],
  };
  let observing = false;
  function watchPage(on) {
    if (on === observing) return;
    observing = on;
    if (on) observer.observe(document.documentElement, OBSERVE);
    else observer.disconnect();
  }
  document.addEventListener('change', (e) => {
    if (page && e.target && e.target.matches && e.target.matches('input[type="checkbox"]')) schedule();
  });

  // ---- paths & hashes ----
  function ensureHash(path) {
    if (!path || shaOf.has(path) || hashing.has(path)) return;
    hashing.add(path);
    crypto.subtle
      .digest('SHA-256', new TextEncoder().encode(path))
      .then((buf) => {
        const hex = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
        hashing.delete(path);
        shaOf.set(path, hex);
        if (!pathOf.has(hex)) pathOf.set(hex, path);
        schedule();
      })
      .catch(() => hashing.delete(path));
  }

  const sectionSha = (el) => {
    const id = el.id;
    const c = elSha.get(el);
    if (c && c.id === id) return c.sha;
    const sha = id.length === 69 && id.startsWith('diff-') && HEX64.test(id.slice(5)) ? id.slice(5) : null;
    elSha.set(el, { id, sha });
    return sha;
  };
  const isSection = (el) => !!sectionSha(el) && el.matches(SECTION_SEL);

  // New diff sections inside an element GitHub just added (a search of the added subtree only).
  // While there is no file tree, also notice one arriving, so findTree() looks again at once.
  function addSections(n) {
    const id = n.id;
    if (id && id.length === 69 && id.startsWith('diff-') && isSection(n)) {
      sections.add(n);
      return;
    }
    if (!treeEl && n.tagName === 'UL' && n.getAttribute('role') === 'tree') treeMissAt = -1e9;
    if (!n.firstElementChild) return; // the parser adds elements before their children
    if (!treeEl && n.querySelector('ul[role="tree"]')) treeMissAt = -1e9;
    for (const s of n.querySelectorAll(SECTION_SEL)) if (sectionSha(s)) sections.add(s);
  }

  // The diff sections on the page: the ones the observer has seen, minus the ones GitHub removed.
  // A full scan runs when a page starts and at most every 2 s after that, as a safety net.
  function fileSections() {
    const now = performance.now();
    if (now - lastFullScan > 2000) {
      lastFullScan = now;
      for (const s of document.querySelectorAll(SECTION_SEL)) if (sectionSha(s) && !isOwnNode(s)) sections.add(s);
    }
    const out = [];
    for (const s of sections) {
      if (s.isConnected && sectionSha(s)) out.push(s);
      else sections.delete(s);
    }
    return out;
  }

  let treeMissAt = -1e9;
  let treeVisible = null; // from a ResizeObserver: a hidden tree measures 0 × 0 (null: not reported yet)
  let treeSizeObserver = null;
  function findTree() {
    if (treeEl && treeEl.isConnected) return treeEl;
    // No tree (hidden file tree, single file view): look again at most twice a second.
    const now = performance.now();
    if (!treeEl && now - treeMissAt < 500) return null;
    const t = document.querySelector(TREE_SEL);
    if (!t) treeMissAt = now;
    if (t !== treeEl) {
      if (treeObserver) treeObserver.disconnect();
      treeObserver = null;
      treeEl = t && !isOwnNode(t) ? t : null;
      treeDirty = true;
      if (treeSizeObserver) treeSizeObserver.disconnect();
      treeSizeObserver = null;
      treeVisible = null;
      if (treeEl) {
        treeSizeObserver = new ResizeObserver((entries) => {
          const r = entries[entries.length - 1].contentRect;
          const v = r.width > 0 || r.height > 0;
          if (v !== treeVisible) {
            treeVisible = v;
            placeBannerNow(); // styles and layout are fresh here, so reading them is free
          }
        });
        treeSizeObserver.observe(treeEl);
        treeObserver = new MutationObserver(() => (treeDirty = true));
        treeObserver.observe(treeEl, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['id', 'aria-expanded', 'data-tree-entry-type'],
        });
      }
    }
    return treeEl;
  }

  // One walk of the tree, redone only when the tree changed: file paths in order, the new page's
  // directory ids, and for the classic page each file's directory rows.
  function readTree(tree) {
    const paths = [];
    const dirIds = [];
    const classicFiles = [];
    const dirOf = (li) => {
      const d = li.parentElement && li.parentElement.closest('li[data-tree-entry-type="directory"]');
      return d && tree.contains(d) ? d : null;
    };
    for (const li of tree.querySelectorAll('li[role="treeitem"]')) {
      const type = li.getAttribute('data-tree-entry-type');
      if (type === 'directory') continue;
      const p = treeItemPath(li);
      if (type === 'file') {
        const dirs = [];
        for (let d = dirOf(li); d; d = dirOf(d)) dirs.push(d);
        classicFiles.push({ path: p, dirs });
      } else if (!p && li.hasAttribute('aria-expanded') && li.id) {
        dirIds.push(li.id);
      }
      if (p) paths.push(p);
    }
    return { paths, dirIds, classicFiles };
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

  function collectFiles(tree, secs) {
    const ordered = [];
    const seen = new Set();
    const push = (p) => {
      if (p && !seen.has(p)) {
        seen.add(p);
        ordered.push(p);
        ensureHash(p);
      }
    };
    if (tree) {
      if (treeDirty) {
        treeInfo = readTree(tree);
        treeDirty = false;
      }
      for (const p of treeInfo.paths) push(p);
    } else {
      treeInfo = EMPTY_TREE;
    }

    const now = performance.now();
    for (const section of secs) {
      // Classic diffs carry their path.
      const classic =
        section.getAttribute('data-tagsearch-path') ||
        (section.parentElement && section.parentElement.getAttribute('data-file-path'));
      if (classic) push(classic);
      const h = sectionSha(section);
      const p = pathOf.get(h);
      if (p && shaOf.get(p) === h) push(p);
      else if (!classic && !(now - (headerTried.get(section) || -1e9) < 1000)) {
        headerTried.set(section, now);
        for (const c of headerCandidates(section)) ensureHash(c);
      }
    }
    onPage = seen;
    // Keep files seen earlier that are not rendered right now (single file mode, virtualized lists).
    for (const p of known) if (!seen.has(p)) ordered.push(p);
    known = ordered;
    return known;
  }

  // Whether GitHub itself shows a file right now. GitHub's filter menu (Viewed files, file
  // extensions) takes filtered files out of both the tree and the diff list; a collapsed folder
  // takes its rows out of the tree too, but those files are still on show. So: a file counts if its
  // row or its diff is on the page, or the nearest folder above it in the tree is collapsed.
  function shownByGitHub(p) {
    if (onPage.has(p)) return true;
    for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) {
      const d = document.getElementById(p.slice(0, i));
      if (d && d.getAttribute('role') === 'treeitem') return d.getAttribute('aria-expanded') === 'false';
    }
    return false;
  }

  // The element wrapping one file section, if it holds only that file and is safe to hide with it.
  function wrapperOf(section) {
    const p = section.parentElement;
    const c = elWrapper.get(section);
    if (c && c.parent === p) return c.wrapper;
    const wrapper = findWrapper(section, p);
    elWrapper.set(section, { parent: p, wrapper });
    return wrapper;
  }
  function findWrapper(section, p) {
    if (!p || p === document.body || p.matches(DIFF_LIST_SEL) || p.matches('main')) return null;
    if (p.tagName === 'COPILOT-DIFF-ENTRY') return p;
    for (const c of p.children) if (c !== section && (c.matches(SECTION_SEL) || c.querySelector(SECTION_SEL))) return null;
    const cls = p.getAttribute('class') || '';
    if (p.childElementCount !== 1 && !/diff-?entry/i.test(cls)) return null;
    // Learn the React wrapper's class so the stylesheet can hide new wrappers before a pass runs.
    if (!wrapperClass) wrapperClass = cls.split(/\s+/).find((k) => /diff-?entry/i.test(k)) || null;
    return p;
  }

  // ---- viewed state ----
  function findViewedEl(scope) {
    const cb = scope.querySelector('input.js-reviewed-checkbox');
    if (cb) return cb;
    for (const b of scope.querySelectorAll('button[aria-pressed]')) {
      const label = `${b.getAttribute('aria-label') || ''} ${b.textContent || ''}`;
      if (/viewed/i.test(label)) return b;
    }
    return null;
  }
  function viewedControl(section) {
    const scope = wrapperOf(section) || section;
    const now = performance.now();
    let c = elViewed.get(section);
    // Look again if the cached control left this file, or none was found a while ago.
    if (!c || (c.el ? !(c.el.isConnected && scope.contains(c.el)) : now - c.at > 2000)) {
      c = { el: findViewedEl(scope), at: now };
      elViewed.set(section, c);
    }
    const e = c.el;
    if (e) return { el: e, viewed: e.tagName === 'INPUT' ? e.checked : e.getAttribute('aria-pressed') === 'true' };
    if (section.hasAttribute('data-file-user-viewed')) return { el: null, viewed: true };
    return null;
  }

  // ---- styles ----
  const cssStr = (s) => '"' + s.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\a ') + '"';
  let styleEl = null;
  function ensureStyle() {
    let style = styleEl && styleEl.isConnected ? styleEl : document.getElementById('pr-deslop-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'pr-deslop-style';
      style.setAttribute(OWN, '');
      (document.head || document.documentElement).appendChild(style);
    }
    return (styleEl = style);
  }
  function buildCss(testPaths, dirPaths) {
    const rules = [`[${HIDE}], [${GH_COUNTER}] { display: none !important; }`];
    // Every selector is keyed on an id or a class, so Chrome only tries it on the matching element.
    // (An attribute-only selector like [class*="…"] is tried on every element on every restyle.)
    const wrapper = wrapperClass ? `.${CSS.escape(wrapperClass)}` : null;
    for (const p of testPaths) {
      const h = shaOf.get(p);
      const sels = [`li#${CSS.escape(p)}`, `copilot-diff-entry[data-file-path=${cssStr(p)}]`];
      if (h) sels.push(`#diff-${h}`, `#file-tree-item-diff-${h}`);
      rules.push(`${sels.join(', ')} { display: none !important; }`);
      // Hides a React wrapper the moment it is rendered, before the next pass marks it.
      if (h && wrapper) rules.push(`${wrapper}:has(> #diff-${h}) { display: none !important; }`);
    }
    for (const d of dirPaths) rules.push(`li#${CSS.escape(d)} { display: none !important; }`);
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
      console.warn('[Degauss]', e);
    }
    // Drop the records of our own changes; keep anything else (GitHub reacting to a click we made).
    const own = [styleEl, bannerEl, counter.ours, placeholderEl].filter(Boolean);
    if (handleRecords(observer.takeRecords(), own)) schedule();
  }

  const testPath = (p) => {
    let v = testCache.get(p);
    if (v === undefined) testCache.set(p, (v = isTest(p)));
    return v;
  };

  function run() {
    const tree = findTree();
    const secs = fileSections();
    const files = collectFiles(tree, secs);
    const tests = files.filter(testPath);
    const testSet = new Set(tests);
    // Only the tests GitHub is still showing are Degauss's to hide, count and offer to Show; ones
    // GitHub's own filters took off the page are left out (but stay in the stylesheet, so they come
    // back already hidden). Without a tree there is nothing to tell them apart by.
    const shown = tree ? files.filter(shownByGitHub) : files;
    const ownTests = shown === files ? tests : shown.filter(testPath);
    const hiding = settings.enabled && !revealed;
    lastStatus = { testCount: ownTests.length };

    // Directories whose files are all tests.
    const hideEls = new Set();
    const dirPaths = [];
    if (hiding && tree) {
      // Classic tree: directory rows with no non-test file under them.
      const withFiles = new Set();
      const withOthers = new Set();
      for (const f of treeInfo.classicFiles) {
        const test = f.path && testSet.has(f.path);
        for (const d of f.dirs) {
          withFiles.add(d);
          if (!test) withOthers.add(d);
        }
      }
      for (const d of withFiles) if (!withOthers.has(d)) hideEls.add(d);
      // New tree: directory ids are paths; count files and tests under every directory prefix.
      if (treeInfo.dirIds.length) {
        const all = new Map();
        const testsIn = new Map();
        for (const p of shown) {
          const test = testSet.has(p);
          for (let i = p.indexOf('/'); i > 0; i = p.indexOf('/', i + 1)) {
            const d = p.slice(0, i);
            all.set(d, (all.get(d) || 0) + 1);
            if (test) testsIn.set(d, (testsIn.get(d) || 0) + 1);
          }
        }
        for (const id of treeInfo.dirIds) {
          const n = all.get(id);
          if (n && n === testsIn.get(id)) dirPaths.push(id);
        }
      }
    }

    // Wrappers around hidden diffs, plus viewed bookkeeping.
    for (const s of secs) {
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
    for (const el of hidden) {
      if (!hideEls.has(el)) {
        el.removeAttribute(HIDE);
        hidden.delete(el);
      }
    }
    for (const el of hideEls) {
      if (!el.hasAttribute(HIDE)) el.setAttribute(HIDE, '');
      hidden.add(el);
    }

    const style = ensureStyle();
    const css = buildCss(hiding ? tests : [], dirPaths);
    if (style.textContent !== css) style.textContent = css;

    updateBanner(ownTests.length);
    updateCounter(tests, ownTests.length, hiding);
    updateSingleFile(secs, testSet, hiding);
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
  const icon = (size) => globalThis.PRDeslopIcon.svg(size, document);

  function updateBanner(testCount) {
    let banner = bannerEl;
    if (!settings.enabled || testCount === 0) {
      if (banner) banner.remove();
      bannerEl = null;
      return;
    }
    if (!banner) {
      banner = bannerEl = el(
        'div',
        { class: 'deslop-banner', [OWN]: '', role: 'status' },
        icon(16),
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
    placeBannerSoon();
  }

  // Placing the summary needs styles (is the tree visible, which ancestor scrolls it). Reading
  // them in the pass would force a style recalculation of the half-loaded page every time. So the
  // tree's visibility comes from its ResizeObserver (reported after layout), placement happens there
  // or in the next animation frame, and it is skipped when nothing moved.
  let placeFrame = 0;
  let placed = { banner: null, tree: null, visible: null };
  function placeBannerSoon() {
    if (placeFrame) return;
    placeFrame = requestAnimationFrame(() => {
      placeFrame = 0;
      placeBannerNow();
    });
  }
  function placeBannerNow() {
    const banner = bannerEl;
    if (!banner || !page) return;
    const tree = treeEl && treeEl.isConnected ? treeEl : null;
    if (tree && treeVisible === null) return; // its ResizeObserver reports shortly and calls us
    const visible = !!tree && treeVisible;
    if (banner.isConnected && placed.banner === banner && placed.tree === tree && placed.visible === visible) return;
    placed = { banner, tree, visible };
    if (visible) {
      if (banner.classList.contains('deslop-floating')) banner.classList.remove('deslop-floating');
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

  function restoreCounter(everywhere = false) {
    if (everywhere) {
      for (const e of document.querySelectorAll(`[${GH_COUNTER}]`)) e.removeAttribute(GH_COUNTER);
      for (const e of document.querySelectorAll('.deslop-counter')) e.remove();
    } else {
      if (counter.widget) counter.widget.removeAttribute(GH_COUNTER);
      if (counter.ours) counter.ours.remove();
    }
    if (counter.observer) counter.observer.disconnect();
    counter.observer = null;
  }

  // `tests` is every test file seen on this page (GitHub's count includes them all); `ownCount` is
  // how many Degauss is hiding itself. With none of its own to hide, GitHub's counter stays.
  function updateCounter(tests, ownCount, hiding) {
    if (!hiding || !settings.replaceViewedCounter || ownCount === 0) {
      if (counter.widget || counter.ours) {
        restoreCounter();
        counter.widget = counter.textEl = counter.ours = null;
      }
      return;
    }
    if (!counter.textEl || !counter.textEl.isConnected || !counter.widget.isConnected) {
      // Search right away when GitHub re-rendered its counter. After a search that found nothing,
      // wait before walking the page again, longer each time (the signed-out page has no counter).
      const now = Date.now();
      const wait = counter.lastMiss + counter.missDelay - now;
      if (wait > 0) {
        if (!counter.retry) counter.retry = setTimeout(() => ((counter.retry = 0), schedule()), wait);
        return;
      }
      restoreCounter();
      counter.ours = null;
      const found = document.body && findCounter();
      if (!found) {
        counter.lastMiss = now;
        counter.missDelay = Math.min(counter.missDelay * 2, 16000);
        return;
      }
      counter.missDelay = 1000;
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
      if (counter.ours) counter.ours.remove();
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
    counter.ours = ours;
    if (!counter.widget.hasAttribute(GH_COUNTER)) counter.widget.setAttribute(GH_COUNTER, '');
    const title = `GitHub's count, including test files: ${ghViewed} / ${ghTotal} files viewed`;
    if (ours.title !== title) ours.title = title;
    const text = `${viewed} / ${total} files viewed`;
    const t = ours.querySelector('.deslop-counter-text');
    if (t.textContent !== text) t.textContent = text;
    const extra = `${plural(ownCount, 'test')} hidden`;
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
    if (placeholderEl) placeholderEl.remove();
    placeholderEl = null;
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
    let ph = placeholderEl;
    const sig = `${path}|${canPrev}|${canNext}`;
    if (!ph || ph.dataset.sig !== sig) {
      if (ph) ph.remove();
      ph = placeholderEl = el(
        'div',
        { class: 'deslop-placeholder', [OWN]: '', 'data-sig': sig },
        icon(48),
        el('div', { class: 'deslop-placeholder-title' }, 'Test file hidden'),
        el('code', { class: 'deslop-placeholder-path' }, path),
        el(
          'div',
          { class: 'deslop-placeholder-actions' },
          el('button', { type: 'button', class: 'deslop-btn deslop-btn-primary', onclick: () => setRevealed(true) }, 'Show test files'),
          ...(canPrev ? [el('button', { type: 'button', class: 'deslop-btn', onclick: () => clickNav('prev') }, '← Skip to previous')] : []),
          ...(canNext ? [el('button', { type: 'button', class: 'deslop-btn', onclick: () => clickNav('next') }, 'Skip to next →')] : [])
        ),
        el('div', { class: 'deslop-placeholder-hint' }, 'Cleared by Degauss')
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
