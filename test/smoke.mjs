// Live smoke test against GitHub's classic (signed-out) Files changed page.
// node test/smoke.mjs   (HEADED=1 to watch)
import path from 'node:path';
import { launchWithExtension, check, waitFor, ROOT } from './lib.mjs';

const URL = 'https://github.com/vercel/next.js/pull/102895/files';
const TEST_PATH = 'test/development/mcp-server/mcp-server-get-errors.test.ts';
const TEST_SHA = '58e6e4c5e2aa2881f337e52bf655eb984da87898f381478ae45327b9cccdc3c8';

const { context, cleanup } = await launchWithExtension();
let failed = false;
try {
  const page = await context.newPage();
  console.log(`smoke: ${URL}`);
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`#diff-${TEST_SHA}`, { state: 'attached', timeout: 20000 });
  check(page.url().endsWith('/files'), 'classic Files changed page loaded');

  const visible = (sel) => page.locator(sel).first().isVisible();
  await waitFor(page, (sha) => {
    const d = document.getElementById(`diff-${sha}`);
    return d && getComputedStyle(d).display === 'none';
  }, TEST_SHA, 'test file diff is hidden');
  check(!(await visible(`#file-tree-item-diff-${TEST_SHA}`)), 'test file is gone from the file tree');
  check(
    !(await page.evaluate(() => {
      const dir = [...document.querySelectorAll('li[data-tree-entry-type="directory"]')].find((li) =>
        li.textContent.includes('test/development/mcp-server')
      );
      return dir && dir.getClientRects().length > 0;
    })),
    'its now-empty directory is gone from the file tree'
  );
  check(await visible(`copilot-diff-entry[data-file-path="${'packages/next/src/server/mcp/tools/get-errors.ts'}"]`), 'non-test diff still visible');
  check(await visible('#file-tree-item-diff-7e158628d292d44f6364e168eeb4829fcbc3ce3385c40d5439ef9c46ee6eaac4'), 'non-test file still in the tree');

  const banner = page.locator('.deslop-banner');
  await banner.waitFor({ state: 'visible' });
  const text = (await banner.innerText()).replace(/\s+/g, ' ');
  check(/1 test file hidden/i.test(text), `summary says "${text}"`);
  check(
    await page.evaluate(() => {
      const b = document.querySelector('.deslop-banner');
      const tree = document.querySelector('ul[role="tree"][aria-label="File Tree"]');
      return b.nextElementSibling === tree && !b.classList.contains('deslop-floating');
    }),
    'summary sits at the top of the file tree'
  );
  const pinned = await page.evaluate(async () => {
    // The classic sidebar (filter box + tree) is itself the sticky scroller: shrink it so it scrolls.
    const b = document.querySelector('.deslop-banner');
    const sidebar = b.closest('.Layout-sidebar');
    sidebar.style.height = '120px';
    sidebar.scrollTop = sidebar.scrollHeight;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const gap = Math.round(b.getBoundingClientRect().top - sidebar.getBoundingClientRect().top);
    const scrolled = sidebar.scrollTop;
    sidebar.scrollTop = 0;
    sidebar.style.height = '';
    return { gap, scrolled, sticky: b.classList.contains('deslop-sticky') };
  });
  check(pinned.sticky && pinned.scrolled > 0 && pinned.gap <= 2, `summary pins to the top while the sidebar scrolls (scrolled ${pinned.scrolled}px, gap ${pinned.gap}px)`);
  await page.screenshot({ path: path.join(ROOT, 'docs', 'classic-hidden.png') });

  await banner.getByRole('button', { name: 'Show' }).click();
  await waitFor(page, (sha) => {
    const d = document.getElementById(`diff-${sha}`);
    return d && getComputedStyle(d).display !== 'none';
  }, TEST_SHA, 'Show brings the test diff back');
  check(await visible(`#file-tree-item-diff-${TEST_SHA}`), 'Show brings the tree entry back');
  check(/1 test file shown/i.test(await banner.innerText()), 'summary switches to "shown"');
  await page.screenshot({ path: path.join(ROOT, 'docs', 'classic-shown.png') });

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.deslop-banner', { timeout: 20000 });
  check(/shown/i.test(await page.locator('.deslop-banner').innerText()), '"Show" survives a reload in the same tab');
  await page.locator('.deslop-banner').getByRole('button', { name: 'Hide' }).click();
  await waitFor(page, (sha) => getComputedStyle(document.getElementById(`diff-${sha}`)).display === 'none', TEST_SHA, 'Hide hides it again');

  // Soft navigation: arrive from the Conversation tab via a client-side link.
  await page.goto(URL.replace(/\/files$/, ''), { waitUntil: 'domcontentloaded' });
  const filesTab = page.locator('a[href$="/pull/102895/files"]').first();
  await filesTab.click();
  await page.waitForURL(/\/files$/, { timeout: 20000 });
  await page.waitForSelector(`#diff-${TEST_SHA}`, { state: 'attached', timeout: 20000 });
  await waitFor(page, (sha) => getComputedStyle(document.getElementById(`diff-${sha}`)).display === 'none', TEST_SHA, 'still hidden after navigating from the Conversation tab');
} catch (e) {
  failed = true;
  console.error(`  ✗ ${e.message}`);
} finally {
  await cleanup();
}
if (failed) process.exit(1);
console.log('smoke: passed');
