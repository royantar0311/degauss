// Runs the extension against a local stand-in for GitHub's signed-in React Files changed page
// (test/fixtures/new-ui.html), served at a github.com URL through Playwright routing.
// node test/fixture.mjs   (HEADED=1 to watch)
import fs from 'node:fs';
import path from 'node:path';
import { launchWithExtension, setSettings, check, waitFor, ROOT } from './lib.mjs';
import { DEFAULTS } from './defaults.mjs';

const BASE = 'https://github.com/acme/widgets/pull/7/files';
const html = fs.readFileSync(path.join(ROOT, 'test/fixtures/new-ui.html'), 'utf8');
const TESTS = ['src/components/Button.test.tsx', 'src/utils/__tests__/format.spec.tsx', 'src/app.test.ts'];
const NON_TESTS = ['src/components/Button.tsx', 'src/utils/format.ts', 'src/app.ts'];

const { context, extensionId, cleanup } = await launchWithExtension();
await context.route('https://github.com/acme/widgets/**', (route) =>
  route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
);

// In-page helpers.
const shown = (page, p) =>
  page.evaluate((p) => {
    const f = window.__fixture.files.find((f) => f.path === p);
    const d = f && document.getElementById(`diff-${f.sha}`);
    return !!d && d.getClientRects().length > 0;
  }, p);
const treeShown = (page, id) =>
  page.evaluate((id) => {
    const li = document.getElementById(id);
    return !!li && li.getClientRects().length > 0;
  }, id);
const current = (page) => page.evaluate(() => window.__fixture.files[window.__fixture.state.current].path);
const counterText = (page) => page.evaluate(() => document.querySelector('.deslop-counter')?.textContent.replace(/\s+/g, ' ').trim());
const ghCounterHidden = (page) =>
  page.evaluate(() => {
    const c = document.querySelector('[class*="ViewedFileProgress-module__ProgressContainer"]');
    return !!c && c.getClientRects().length === 0;
  });

let failed = false;
try {
  // ---------------- all files mode ----------------
  console.log('fixture: all files mode');
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[role="region"][id^="diff-"]');
  await waitFor(page, () => !!document.querySelector('.deslop-banner'), null, 'summary banner appears');
  // Diff ids are SHA-256 hashes computed asynchronously, so the diff rules can land a pass after the
  // banner (the tree items, keyed on the path, are hidden at once).
  await waitFor(
    page,
    (paths) =>
      paths.every((p) => {
        const f = window.__fixture.files.find((f) => f.path === p);
        const d = f && document.getElementById(`diff-${f.sha}`);
        return !!d && d.getClientRects().length === 0;
      }),
    TESTS,
    'test diffs hidden'
  );

  for (const p of TESTS) check(!(await shown(page, p)), `diff hidden: ${p}`);
  for (const p of NON_TESTS) check(await shown(page, p), `diff shown: ${p}`);
  for (const p of TESTS) check(!(await treeShown(page, p)), `tree item hidden: ${p}`);
  for (const p of NON_TESTS) check(await treeShown(page, p), `tree item shown: ${p}`);
  check(!(await treeShown(page, 'src/utils/__tests__')), 'directory holding only tests is hidden');
  check(await treeShown(page, 'src/components'), 'directory with a non-test file stays');
  check(
    await page.evaluate(() =>
      [...document.querySelectorAll('[class*="PullRequestDiffsList-module__diffEntry"]')].every(
        (w) => w.getClientRects().length > 0 || w.hasAttribute('data-deslop-hide')
      )
    ),
    'hidden diffs take their diffEntry wrapper with them (no empty boxes)'
  );
  check(/3 test files hidden/i.test(await page.locator('.deslop-banner').innerText()), 'summary says 3 test files hidden');
  check(
    await page.evaluate(() => {
      const b = document.querySelector('.deslop-banner');
      return b.nextElementSibling === document.querySelector('.tree-scroll') && b.previousElementSibling.matches('input');
    }),
    'summary sits between the filter box and the scrolling tree, outside the scroller'
  );
  const pinned = await page.evaluate(async () => {
    const b = document.querySelector('.deslop-banner');
    const scroller = document.querySelector('.tree-scroll');
    const before = b.getBoundingClientRect().top;
    scroller.scrollTop = scroller.scrollHeight;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const after = b.getBoundingClientRect().top;
    const scrolled = scroller.scrollTop;
    scroller.scrollTop = 0;
    return { before, after, scrolled };
  });
  check(pinned.scrolled > 0 && pinned.before === pinned.after, `summary stays put while the tree scrolls (scrolled ${pinned.scrolled}px)`);

  // Viewed counter: GitHub says 1 of 6 (Button.tsx); ours counts 3 non-test files.
  await waitFor(page, () => !!document.querySelector('.deslop-counter'), null, 'our viewed counter appears');
  check((await counterText(page)) === '1 / 3 files viewed · 3 tests hidden', `counter reads "${await counterText(page)}"`);
  check(await ghCounterHidden(page), "GitHub's counter is hidden");
  check(
    (await page.getAttribute('.deslop-counter', 'title')).includes('1 / 6 files viewed'),
    "tooltip keeps GitHub's original numbers"
  );
  await page.screenshot({ path: path.join(ROOT, 'docs', 'new-ui-hidden.png') });

  // Mark a visible file viewed (re-renders everything with fresh nodes, like React).
  await page.evaluate(() => {
    const f = window.__fixture.files.find((f) => f.path === 'src/utils/format.ts');
    document.getElementById(`diff-${f.sha}`).querySelector('button[aria-pressed]').click();
  });
  await waitFor(page, () => document.querySelector('.deslop-counter')?.textContent.includes('2 / 3'), null, 'counter follows Viewed clicks: 2 / 3');
  for (const p of TESTS) check(!(await shown(page, p)), `still hidden after re-render: ${p}`);
  check(await ghCounterHidden(page), "GitHub's counter stays hidden after re-render");

  // A test file GitHub counts as viewed must not inflate our count.
  await page.evaluate(() => {
    window.__fixture.files.find((f) => f.path === 'src/app.test.ts').viewed = true;
    window.__fixture.render();
  });
  await waitFor(page, () => document.querySelector('.deslop-counter')?.title.includes('3 / 6'), null, 'GitHub now counts 3 / 6');
  check((await counterText(page)).startsWith('2 / 3'), 'ours still 2 / 3 (viewed test file subtracted)');

  // Show / Hide from the banner.
  await page.locator('.deslop-banner button', { hasText: 'Show' }).click();
  await waitFor(page, () => document.querySelector('.deslop-banner')?.textContent.includes('shown'), null, 'Show reveals tests');
  for (const p of TESTS) check(await shown(page, p), `revealed: ${p}`);
  check(await treeShown(page, 'src/utils/__tests__'), 'test-only directory is back');
  check(!(await ghCounterHidden(page)) && !(await page.$('.deslop-counter')), "GitHub's counter is restored while tests are shown");
  await page.screenshot({ path: path.join(ROOT, 'docs', 'new-ui-shown.png') });
  await page.locator('.deslop-banner button', { hasText: 'Hide' }).click();
  await waitFor(page, () => document.querySelector('.deslop-banner')?.textContent.includes('hidden'), null, 'Hide hides them again');

  // Popup ↔ content script messages (the popup uses the same calls).
  const ext = await context.newPage();
  await ext.goto(`chrome-extension://${extensionId}/src/popup.html`);
  const status = await ext.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      const res = await chrome.tabs.sendMessage(t.id, { type: 'pr-deslop:status' }).catch(() => null);
      if (res && res.onFilesPage) {
        const after = await chrome.tabs.sendMessage(t.id, { type: 'pr-deslop:set-revealed', revealed: true });
        return { before: res, after };
      }
    }
    return null;
  });
  check(status && status.before.testCount === 3 && status.before.revealed === false, 'popup status: 3 tests, hidden');
  check(status.after.revealed === true, 'popup can reveal tests for the page');
  await page.bringToFront();
  await waitFor(page, () => document.querySelector('.deslop-banner')?.textContent.includes('shown'), null, 'page reflects the popup toggle');
  await page.locator('.deslop-banner button', { hasText: 'Hide' }).click();

  // Global off switch.
  await setSettings(context, extensionId, { enabled: false });
  await page.bringToFront();
  await waitFor(page, () => !document.querySelector('.deslop-banner'), null, 'turning the extension off removes the banner');
  for (const p of TESTS) check(await shown(page, p), `visible when off: ${p}`);
  check(!(await ghCounterHidden(page)), "GitHub's counter is back when off");
  await setSettings(context, extensionId, { enabled: true });
  await waitFor(page, () => !!document.querySelector('.deslop-banner'), null, 'turning it back on restores hiding');

  // Custom patterns.
  await setSettings(context, extensionId, { patterns: '*.spec.tsx\n**/__tests__/**' });
  await waitFor(page, () => /1 test file hidden/.test(document.querySelector('.deslop-banner')?.textContent || ''), null, 'custom patterns apply live');
  check(await shown(page, 'src/app.test.ts'), 'files no longer matching come back');
  await setSettings(context, extensionId, { patterns: DEFAULTS.patterns });

  // Opt-in: mark hidden test files as Viewed.
  await setSettings(context, extensionId, { autoMarkViewed: true });
  await waitFor(
    page,
    (tests) => tests.every((p) => window.__fixture.files.find((f) => f.path === p).viewed),
    TESTS,
    'autoMarkViewed clicks Viewed on every hidden test file'
  );
  await waitFor(page, () => document.querySelector('.deslop-counter')?.title.includes('5 / 6'), null, 'GitHub counts the auto-marked tests (5 / 6)');
  check((await counterText(page)).startsWith('2 / 3'), `our counter is unaffected by auto-marked tests: "${await counterText(page)}"`);
  await setSettings(context, extensionId, { autoMarkViewed: false });

  // Soft navigation away and back.
  await page.click('#to-conversation');
  await waitFor(page, () => !document.querySelector('.deslop-banner, .deslop-counter'), null, 'leaving Files changed removes our UI');
  await page.click('#to-files');
  await waitFor(page, () => !!document.querySelector('.deslop-banner'), null, 'coming back via pushState hides tests again');
  await waitFor(
    page,
    (p) => {
      const f = window.__fixture.files.find((f) => f.path === p);
      const d = document.getElementById(`diff-${f.sha}`);
      return !!d && d.getClientRects().length === 0;
    },
    TESTS[0],
    'test diff hidden after soft navigation'
  );

  // ---------------- no tree: paths come from the diff headers ----------------
  console.log('fixture: no file tree (paths from diff headers, incl. a rename)');
  const noTree = await context.newPage();
  await noTree.goto(`${BASE}?notree=1`, { waitUntil: 'domcontentloaded' });
  await waitFor(noTree, () => /3 test files hidden/i.test(document.querySelector('.deslop-banner')?.textContent || ''), null, 'tests recognised from header text');
  for (const p of TESTS) check(!(await shown(noTree, p)), `hidden: ${p}`);
  check(await shown(noTree, 'src/app.ts'), 'renamed file (old → new in header) recognised and shown');
  check(await noTree.evaluate(() => document.querySelector('.deslop-banner').classList.contains('deslop-floating')), 'summary floats when there is no tree');
  await noTree.close();

  // ---------------- single file mode ----------------
  console.log('fixture: single file mode');
  const single = await context.newPage();
  await single.goto(`${BASE}?single=1`, { waitUntil: 'domcontentloaded' });
  await waitFor(single, () => window.__fixture?.state.current === 1, null, 'lands on a test file first → skips forward to Button.tsx');
  const next = single.locator('button[aria-label="Next file"]');
  const prev = single.locator('button[aria-label="Previous file"]');
  await next.click();
  await waitFor(single, () => window.__fixture.state.current === 3, null, 'Next over a test file → format.ts');
  check(await shown(single, 'src/utils/format.ts'), 'format.ts is on screen');
  await next.click();
  await waitFor(single, () => window.__fixture.state.current === 5, null, 'Next over a test file → app.ts');
  await prev.click();
  await waitFor(single, () => window.__fixture.state.current === 3, null, 'Previous over a test file → back to format.ts');
  await prev.click();
  await waitFor(single, () => window.__fixture.state.current === 1, null, 'Previous over a test file → back to Button.tsx');
  await prev.click();
  await waitFor(single, () => window.__fixture.state.current === 0 && !!document.querySelector('.deslop-placeholder'), null, 'first file is a test and nothing precedes it → placeholder');
  const ph = (await single.locator('.deslop-placeholder').innerText()).replace(/\s+/g, ' ');
  check(/test file hidden/i.test(ph) && ph.includes('src/components/Button.test.tsx'), `placeholder names the file: "${ph}"`);
  check(!/previous/i.test(ph) && /skip to next/i.test(ph), 'placeholder offers only the directions that exist');
  await single.screenshot({ path: path.join(ROOT, 'docs', 'single-file-placeholder.png') });
  await single.locator('.deslop-placeholder button', { hasText: 'Skip to next' }).click();
  await waitFor(single, () => window.__fixture.state.current === 1 && !document.querySelector('.deslop-placeholder'), null, 'Skip button moves on and the placeholder goes away');

  await setSettings(context, extensionId, { singleFileMode: 'placeholder' });
  await single.bringToFront();
  await next.click();
  await waitFor(single, () => window.__fixture.state.current === 2 && !!document.querySelector('.deslop-placeholder'), null, 'placeholder mode: stays on the test file with a notice');
  await single.waitForTimeout(500);
  check((await current(single)) === 'src/utils/__tests__/format.spec.tsx', 'placeholder mode does not auto-skip');
  await single.locator('.deslop-placeholder button', { hasText: 'Show test files' }).click();
  await waitFor(single, () => !document.querySelector('.deslop-placeholder'), null, 'Show from the placeholder reveals the file');
  check(await shown(single, 'src/utils/__tests__/format.spec.tsx'), 'test diff visible after Show');
  await setSettings(context, extensionId, { singleFileMode: 'skip' });

  // ---------------- GitHub's own filters ----------------
  // Degauss only counts (and offers to Show) test files it is hiding itself, not ones GitHub's
  // filter menu already took off the page.
  console.log('fixture: test files GitHub itself filters out');
  const gh = await context.newPage();
  await gh.goto(BASE, { waitUntil: 'domcontentloaded' });
  const bannerSays = (re, message) =>
    waitFor(gh, (src) => new RegExp(src, 'i').test(document.querySelector('.deslop-banner')?.textContent || ''), re.source, message);
  await bannerSays(/3 test files hidden/, '3 test files hidden to start');
  await waitFor(gh, () => /1 \/ 3 files viewed · 3 tests hidden/i.test(document.querySelector('.deslop-counter')?.textContent || ''), null, 'counter: 1 / 3 files viewed · 3 tests hidden');
  // A test viewed earlier, then "Viewed files" unticked in GitHub's filter menu.
  await gh.evaluate(() => {
    window.__fixture.files.find((f) => f.path === 'src/components/Button.test.tsx').viewed = true;
    window.__fixture.render();
  });
  await gh.waitForTimeout(600);
  await gh.evaluate(() => window.__fixture.filter({ showViewed: false }));
  await bannerSays(/2 test files hidden/, 'Viewed files unticked: the viewed test GitHub hides is not counted');
  await waitFor(gh, () => /1 \/ 3 files viewed · 2 tests hidden/i.test(document.querySelector('.deslop-counter')?.textContent || ''), null, 'counter still counts non-test files right: 1 / 3 · 2 tests hidden');
  await gh.evaluate(() => window.__fixture.filter({ exts: ['.ts'] }));
  await bannerSays(/1 test file hidden/, 'only .ts files shown by GitHub: 1 test file hidden');
  check(!(await shown(gh, 'src/app.test.ts')) && (await shown(gh, 'src/app.ts')), 'the .ts test is still hidden, the .ts code shown');
  await gh.evaluate(() => {
    for (const f of window.__fixture.files) if (/\.(test|spec)\./.test(f.path)) f.viewed = true;
    window.__fixture.filter({ exts: null });
  });
  await waitFor(gh, () => !document.querySelector('.deslop-banner'), null, 'every test viewed and filtered out by GitHub: no summary, nothing to Show');
  await waitFor(gh, () => !document.querySelector('.deslop-counter'), null, "and GitHub's own counter is back");
  check(!(await ghCounterHidden(gh)), "GitHub's counter is visible");
  await gh.evaluate(() => window.__fixture.filter({ showViewed: true }));
  check(!(await shown(gh, TESTS[0])), 'Viewed files ticked again: the tests come back already hidden');
  await bannerSays(/3 test files hidden/, 'and are counted again');
  await gh.close();

  console.log('fixture: a collapsed folder still counts its hidden tests');
  const fold = await context.newPage();
  await fold.goto(`${BASE}?single=1`, { waitUntil: 'domcontentloaded' });
  await waitFor(fold, () => window.__fixture?.state.current === 1 && /3 test files hidden/i.test(document.querySelector('.deslop-banner')?.textContent || ''), null, 'single file mode on Button.tsx, 3 tests hidden');
  await fold.evaluate(() => window.__fixture.toggleDir('src/components'));
  check(!(await fold.evaluate(() => !!document.getElementById('src/components/Button.test.tsx'))), 'src/components collapsed: its rows are gone from the tree');
  await fold.waitForTimeout(600);
  check(/3 test files hidden/i.test(await fold.evaluate(() => document.querySelector('.deslop-banner')?.textContent || '')), 'still 3 test files hidden');
  await fold.close();
} catch (e) {
  failed = true;
  console.error(`  ✗ ${e.message}`);
} finally {
  await cleanup();
}
if (failed) process.exit(1);
console.log('fixture: passed');
