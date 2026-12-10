// The ⚡ Approve button against test/fixtures/review.html, a stand-in for the review flow on
// GitHub's signed-in pull request pages, served at github.com URLs through Playwright routing.
// node test/approve.mjs   (HEADED=1 to watch)
import fs from 'node:fs';
import path from 'node:path';
import { launchWithExtension, setSettings, check, waitFor, ROOT } from './lib.mjs';

const html = fs.readFileSync(path.join(ROOT, 'test/fixtures/review.html'), 'utf8');
const PR = (n) => `https://github.com/acme/widgets/pull/${n}`;
const BTN = '.deslop-approve';

const { context, extensionId, cleanup } = await launchWithExtension();
await context.route('https://github.com/acme/widgets/**', (route) =>
  route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
);

const shown = (page, message, timeout) =>
  waitFor(page, () => document.querySelector('.deslop-approve')?.textContent.trim().toLowerCase() === 'approve', null, message, timeout);
const stateIs = (page, state, message, timeout) =>
  waitFor(page, (s) => document.querySelector('.deslop-approve')?.dataset.state === s, state, message, timeout);
const info = (page) =>
  page.evaluate(() => {
    const b = document.querySelector('.deslop-approve');
    const d = document.getElementById('anchored-review-title')?.closest('[role="dialog"]');
    return {
      label: b && b.textContent.trim().toUpperCase(),
      title: b && b.title,
      reviews: window.__reviews,
      opens: window.__dialogOpens,
      dialog: d ? { opacity: getComputedStyle(d).opacity, approve: d.querySelector('input[value="approve"]').checked } : null,
    };
  });
const corner = async (page, name) => {
  const box = await page.locator(BTN).boundingBox();
  await page.screenshot({
    path: path.join(ROOT, 'docs', name),
    clip: { x: box.x - 16, y: box.y - 12, width: box.width + 36, height: box.height + 28 },
  });
};

let failed = false;
try {
  const page = await context.newPage();
  let s;

  console.log('approve: on every tab of a pull request');
  for (const tab of ['', '/commits', '/checks', '/changes']) {
    await page.goto(PR(7) + tab);
    await shown(page, `shown on /pull/7${tab}`);
  }

  console.log('approve: one click approves through GitHub’s review dialog');
  await page.goto(PR(7));
  await shown(page, 'shown');
  await corner(page, 'approve-idle.png');
  await page.click(BTN);
  await stateIs(page, 'charging', 'charges first');
  s = await info(page);
  check(s.label === 'CANCEL', 'reads CANCEL while it charges');
  check(s.opens === 0, 'GitHub’s dialog is not opened while it charges');
  await page.waitForTimeout(450);
  await corner(page, 'approve-charging.png');
  await waitFor(page, () => window.__reviews.length === 1, null, 'a review is submitted', 5000);
  s = await info(page);
  check(s.reviews[0].event === 'approve' && s.reviews[0].body === '', 'it is an approval with no comment');
  check(await page.evaluate(() => window.__firstFrameOpacity.length === 1 && window.__firstFrameOpacity[0] === '0'), 'GitHub’s dialog never painted visibly');
  await stateIs(page, 'done', 'turns into APPROVED');
  s = await info(page);
  check(s.label === 'APPROVED' && !s.dialog, 'reads APPROVED and the dialog is gone');
  await corner(page, 'approve-done.png');
  await page.click(BTN);
  await page.waitForTimeout(1500);
  check((await info(page)).reviews.length === 1, 'clicking APPROVED does nothing');

  console.log('approve: clicking again while it charges cancels');
  await page.goto(PR(8));
  await shown(page, 'shown');
  await page.click(BTN);
  await page.waitForTimeout(250);
  await page.click(BTN);
  await page.waitForTimeout(1500);
  s = await info(page);
  check(s.reviews.length === 0 && s.opens === 0, 'nothing submitted, GitHub’s dialog never opened');
  check(s.label === 'APPROVE', 'back to APPROVE');
  await page.click(BTN);
  await page.evaluate(() => history.pushState({}, '', '/acme/widgets/pull/99'));
  await page.waitForTimeout(1600);
  s = await info(page);
  check(s.reviews.length === 0 && s.opens === 0, 'moving to another PR while it charges cancels it');

  console.log('approve: when GitHub won’t let you approve');
  await page.goto(`${PR(9)}?noaccess=1`);
  await shown(page, 'shown');
  await page.click(BTN);
  await stateIs(page, 'error', 'shows an error', 5000);
  s = await info(page);
  check(s.label === 'CAN’T APPROVE', `reads CAN’T APPROVE (${s.label})`);
  check(/explicit access/.test(s.title), 'hover shows GitHub’s reason');
  check(s.reviews.length === 0 && !s.dialog, 'nothing submitted, the dialog is closed again');
  await stateIs(page, 'idle', 'goes back to APPROVE after a few seconds', 8000);

  console.log('approve: a note in the review box is left for you to submit');
  await page.goto(`${PR(10)}?draft=${encodeURIComponent('Nice one')}`);
  await shown(page, 'shown');
  await page.click(BTN);
  await stateIs(page, 'info', 'says the note needs you', 5000);
  s = await info(page);
  check(s.label === 'CHECK NOTE', `reads CHECK NOTE (${s.label})`);
  check(s.reviews.length === 0, 'nothing submitted');
  check(s.dialog && s.dialog.opacity === '1' && s.dialog.approve, 'the dialog is visible with Approve selected');

  console.log('approve: when GitHub rejects the submit');
  await page.goto(`${PR(11)}?fail=1`);
  await shown(page, 'shown');
  await page.click(BTN);
  await stateIs(page, 'error', 'shows an error', 8000);
  s = await info(page);
  check(s.label === 'NOT SENT' && /Could not submit/.test(s.title), `reads NOT SENT, hover shows GitHub’s error (${s.label})`);
  check(s.dialog && s.dialog.opacity === '1', 'the dialog is shown so you can see it');

  console.log('approve: where it can’t work');
  await page.goto(`${PR(12)}?slow=1`);
  await shown(page, 'shown when GitHub’s header renders late', 8000);
  await page.goto(`${PR(13)}?noreview=1`);
  await page.waitForTimeout(2800);
  check(!(await page.$(BTN)), 'hidden without GitHub’s review button (signed out)');
  await page.goto('https://github.com/acme/widgets/issues/3');
  await page.waitForTimeout(1500);
  check(!(await page.$(BTN)), 'hidden off pull request pages');

  console.log('approve: the setting');
  await page.goto(PR(14));
  await shown(page, 'shown');
  await setSettings(context, extensionId, { approveButton: false });
  await waitFor(page, () => !document.querySelector('.deslop-approve'), null, 'turning it off removes it');
  await setSettings(context, extensionId, { approveButton: true });
  await shown(page, 'turning it back on brings it back');
} catch (e) {
  failed = true;
  console.error(`  ✗ ${e.message}`);
} finally {
  await cleanup();
}
if (failed) process.exit(1);
console.log('approve: passed');
