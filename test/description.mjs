// The description collapse bar: a fixture of the signed-in React Overview tab (served at
// github.com URLs through Playwright routing) and a live classic Conversation tab.
// node test/description.mjs   (HEADED=1 to watch)
import fs from 'node:fs';
import path from 'node:path';
import { launchWithExtension, setSettings, check, waitFor, ROOT } from './lib.mjs';

const html = fs.readFileSync(path.join(ROOT, 'test/fixtures/overview.html'), 'utf8');
const LIVE = 'https://github.com/vercel/next.js/pull/102674';
const BODY = 'section[aria-labelledby="_r_l_"] .markdown-body';

const { context, extensionId, cleanup } = await launchWithExtension();
await context.route('https://github.com/acme/widgets/**', (route) =>
  route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
);
const height = (page, sel) => page.evaluate((sel) => Math.round(document.querySelector(sel).getBoundingClientRect().height), sel);
const inView = (page, sel) =>
  page.evaluate((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return r.top >= 0 && r.bottom <= window.innerHeight;
  }, sel);

let failed = false;
try {
  console.log('description: React Overview fixture');
  const page = await context.newPage();
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto('https://github.com/acme/widgets/pull/7');
  await waitFor(page, () => !!document.querySelector('.deslop-desc-bar'), null, 'collapse bar appears on a long description');
  check(
    await page.evaluate((sel) => document.querySelector('.deslop-desc-bar').nextElementSibling === document.querySelector(sel), BODY),
    'bar sits right above the description, not above a comment'
  );
  await waitFor(page, (sel) => document.querySelector(sel).getBoundingClientRect().height <= 141, BODY, 'a long description starts collapsed by default');
  const label = (await page.locator('.deslop-desc-toggle').innerText()).replace(/\s+/g, ' ');
  check(/description/i.test(label) && /words/i.test(label) && /expand/i.test(label), `bar reads "${label}"`);
  await page.click('.deslop-desc-toggle');
  await waitFor(page, (sel) => document.querySelector(sel).getBoundingClientRect().height > 800, BODY, 'the bar expands it');
  await page.screenshot({ path: path.join(ROOT, 'docs', 'description-expanded.png') });

  await page.evaluate((sel) => window.scrollTo(0, document.querySelector(sel).getBoundingClientRect().top + window.scrollY + 600), BODY);
  await waitFor(page, () => document.querySelector('.deslop-desc-float') && !document.querySelector('.deslop-desc-float').hidden, null, 'floating Collapse button shows while reading deep in the description');
  await waitFor(page, () => !!document.querySelector('.deslop-approve'), null, 'the Approve button is in the corner too');
  check(
    await page.evaluate(() => {
      const a = document.querySelector('.deslop-desc-float').getBoundingClientRect();
      const b = document.querySelector('.deslop-approve').getBoundingClientRect();
      return a.bottom + 8 <= b.top;
    }),
    'the Collapse button sits above the Approve button'
  );
  await page.screenshot({ path: path.join(ROOT, 'docs', 'description-floating.png') });
  await page.click('.deslop-desc-float');
  await waitFor(page, (sel) => document.querySelector(sel).getBoundingClientRect().height <= 141, BODY, 'floating button collapses it to a preview');
  check(await inView(page, '.deslop-desc-bar'), 'and scrolls back to the bar');
  check(await page.evaluate(() => document.querySelector('.deslop-desc-float').hidden), 'floating button hides once collapsed');
  check((await page.getAttribute('.deslop-desc-toggle', 'aria-expanded')) === 'false', 'aria-expanded follows');
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(ROOT, 'docs', 'description-collapsed.png') });

  await page.reload();
  await waitFor(page, (sel) => !!document.querySelector('.deslop-desc-bar') && document.querySelector(sel).getBoundingClientRect().height <= 141, BODY, 'collapsed state is remembered for the PR after a reload');

  await page.click(`${BODY} p >> nth=0`);
  await waitFor(page, (sel) => document.querySelector(sel).getBoundingClientRect().height > 800, BODY, 'clicking the faded preview expands it');
  check(page.url().endsWith('/pull/7'), 'and does not follow the link under the click');
  await page.click('.deslop-desc-toggle');
  await waitFor(page, (sel) => document.querySelector(sel).getBoundingClientRect().height <= 141, BODY, 'bar collapses');
  await page.evaluate(() => window.__fixture.rerender());
  await waitFor(page, (sel) => !!document.querySelector('.deslop-desc-bar') && document.querySelector(sel).getBoundingClientRect().height <= 141, BODY, 'survives the description being re-rendered with new nodes');
  await page.click('.deslop-desc-toggle');
  await waitFor(page, (sel) => document.querySelector(sel).getBoundingClientRect().height > 800, BODY, 'bar expands');

  const short = await context.newPage();
  await short.goto('https://github.com/acme/widgets/pull/9?short=1');
  await short.waitForTimeout(800);
  check(!(await short.$('.deslop-desc-bar')), 'short descriptions get no bar');
  await short.close();

  await page.reload();
  await waitFor(page, (sel) => !!document.querySelector('.deslop-desc-bar') && document.querySelector(sel).getBoundingClientRect().height > 800, BODY, 'a PR you expanded stays expanded');
  await setSettings(context, extensionId, { descriptionStartCollapsed: false });
  const fresh = await context.newPage();
  await fresh.goto('https://github.com/acme/widgets/pull/8');
  await waitFor(fresh, (sel) => !!document.querySelector('.deslop-desc-bar') && document.querySelector(sel).getBoundingClientRect().height > 800, BODY, 'with "start collapsed" off, a PR you have not touched starts expanded');
  await fresh.close();
  await setSettings(context, extensionId, { descriptionAccordion: false });
  await page.bringToFront();
  await waitFor(page, () => !document.querySelector('.deslop-desc-bar'), null, 'turning the option off removes the bar');
  await setSettings(context, extensionId, { descriptionAccordion: true, descriptionStartCollapsed: true });

  console.log(`description: live classic page ${LIVE}`);
  const live = await context.newPage();
  await live.setViewportSize({ width: 1400, height: 900 });
  await live.goto(LIVE, { waitUntil: 'domcontentloaded' });
  await waitFor(live, () => !!document.querySelector('.deslop-desc-bar'), null, 'collapse bar appears', 20000);
  check(
    await live.evaluate(() => {
      const bar = document.querySelector('.deslop-desc-bar');
      return bar.nextElementSibling.matches('.js-comment-body') && !!bar.closest('[id^="pullrequest-"]');
    }),
    'bar sits right above the PR description (not a comment)'
  );
  await waitFor(live, () => document.querySelector('[data-deslop-collapsed]')?.getBoundingClientRect().height <= 141, null, 'description starts collapsed to a preview');
  await live.evaluate(() => document.querySelector('.deslop-desc-bar').scrollIntoView({ block: 'center' }));
  await live.screenshot({ path: path.join(ROOT, 'docs', 'description-classic.png') });
} catch (e) {
  failed = true;
  console.error(`  ✗ ${e.message}`);
} finally {
  await cleanup();
}
if (failed) process.exit(1);
console.log('description: passed');
