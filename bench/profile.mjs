// Where the extension spends its time: a sampled CPU profile of one benchmark scenario, with the
// extension loaded, attributed to the extension's own functions.
//
//   node bench/profile.mjs                 big-pr, 1000 files
//   node bench/profile.mjs --files 300 --url https://github.com/angular/angular/pull/71209/files
//
// Each sample whose stack goes through the extension is charged to the deepest extension function
// on it, so DOM calls (querySelectorAll, getComputedStyle, forced layout) count against the
// function that made them. The second table shows which DOM/native calls those were.
import { launchWithExtension } from '../test/lib.mjs';
import { bigPrHtml } from './fixture.mjs';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const FILES = Number(arg('files', 1000));
const URL = arg('url', 'https://github.com/acme/widgets/pull/1/files');
const live = !URL.includes('/acme/widgets/');
const fixture = bigPrHtml({ files: FILES });

const { context, cleanup } = await launchWithExtension();
try {
  await context.route('https://github.com/acme/widgets/**', (route) => {
    const blank = route.request().url().endsWith('/__blank');
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: blank ? '<!doctype html><title>blank</title>' : fixture });
  });
  const page = await context.newPage();
  if (live) await page.goto(URL, { waitUntil: 'networkidle' }); // warm the cache
  await page.goto('https://github.com/acme/widgets/__blank');
  const cdp = await context.newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 50 });
  await cdp.send('Profiler.start');
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  if (live) await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
  else await page.waitForFunction(() => window.__benchDone === true, null, { timeout: 60000, polling: 200 });
  await page.waitForTimeout(500);
  const { profile } = await cdp.send('Profiler.stop');
  report(profile);
} finally {
  await cleanup();
}

function report(profile) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const isExt = (n) => n.callFrame.url.startsWith('chrome-extension://');
  const label = (n) => `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber + 1}`;
  const byFn = new Map();
  const byNative = new Map();
  let ext = 0;
  let total = 0;
  profile.samples.forEach((id, i) => {
    const dt = (profile.timeDeltas[i + 1] ?? profile.timeDeltas[i]) / 1000;
    total += dt;
    let deepestExt = null;
    for (let n = nodes.get(id); n; n = nodes.get(parent.get(n.id))) {
      if (isExt(n)) {
        deepestExt = n;
        break;
      }
    }
    if (!deepestExt) return;
    ext += dt;
    const k = label(deepestExt);
    byFn.set(k, (byFn.get(k) || 0) + dt);
    const leaf = nodes.get(id);
    if (!isExt(leaf)) {
      const nk = `${leaf.callFrame.functionName || leaf.callFrame.url || '(native)'}  ← ${deepestExt.callFrame.functionName || '(anonymous)'}`;
      byNative.set(nk, (byNative.get(nk) || 0) + dt);
    }
  });
  const top = (m, n) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
  console.log(`profile: ${URL}  sampled ${total.toFixed(0)} ms, extension ${ext.toFixed(1)} ms\n`);
  console.log('extension functions (incl. the DOM calls they make):');
  for (const [k, v] of top(byFn, 20)) console.log(`  ${v.toFixed(1).padStart(7)} ms  ${k}`);
  console.log('\nDOM / native calls made by the extension:');
  for (const [k, v] of top(byNative, 15)) console.log(`  ${v.toFixed(1).padStart(7)} ms  ${k}`);
}
