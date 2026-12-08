// Benchmark: the same pages with and without the extension, measured from Chrome's own trace.
//
//   node bench/run.mjs                      all scenarios, 5 runs each
//   node bench/run.mjs --runs 3 --only big-pr,live-classic
//   node bench/run.mjs --json out.json      also write the raw numbers
//
// Per run it records, on the page's main thread:
//   busy    total main-thread task time
//   style   style recalculation (UpdateLayoutTree)
//   layout  layout
//   ext     time inside the extension's own scripts (callbacks and script evaluation), including
//           any style/layout they force
//   forced  the part of ext spent in forced style/layout
//   calls   how many times the extension's code was entered, and the longest single entry
// and prints the median of each, without and with the extension.
import fs from 'node:fs';
import { launchWithExtension } from '../test/lib.mjs';
import { bigPrHtml } from './fixture.mjs';

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : dflt;
};
const RUNS = Number(arg('runs', 5));
const FILES = Number(arg('files', 1000));
const ONLY = arg('only', '')
  .split(',')
  .filter(Boolean);
const JSON_OUT = arg('json', '');

const fixture = bigPrHtml({ files: FILES });
const SCENARIOS = [
  {
    name: 'big-pr',
    about: `synthetic React Files changed page, ${FILES} files, diffs load progressively, then 30 Viewed toggles`,
    url: 'https://github.com/acme/widgets/pull/1/files',
    done: (page) => page.waitForFunction(() => window.__benchDone === true, null, { timeout: 60000, polling: 200 }),
  },
  {
    name: 'big-not-pr',
    about: 'the same page at a URL the extension does not act on (every GitHub page pays this)',
    url: 'https://github.com/acme/widgets/compare/main...feature',
    done: (page) => page.waitForFunction(() => window.__benchDone === true, null, { timeout: 60000, polling: 200 }),
  },
  {
    name: 'live-classic',
    about: 'live classic page, signed out: angular/angular#71209 (175 files, 30 tests)',
    url: 'https://github.com/angular/angular/pull/71209/files',
    live: true,
    done: (page) => page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {}),
  },
].filter((s) => !ONLY.length || ONLY.includes(s.name));

// ---- trace analysis ----
const isExt = (e) => {
  const url = e.args && e.args.data && e.args.data.url;
  return typeof url === 'string' && url.startsWith('chrome-extension://');
};
function analyze(events) {
  const mains = new Set(
    events.filter((e) => e.ph === 'M' && e.name === 'thread_name' && e.args && e.args.name === 'CrRendererMain').map((e) => `${e.pid}:${e.tid}`)
  );
  const byThread = new Map();
  for (const e of events) {
    if (e.ph !== 'X' || !mains.has(`${e.pid}:${e.tid}`)) continue;
    const k = `${e.pid}:${e.tid}`;
    if (!byThread.has(k)) byThread.set(k, []);
    byThread.get(k).push(e);
  }
  const r = { busy: 0, style: 0, layout: 0, ext: 0, forced: 0, calls: 0, maxCall: 0 };
  for (const list of byThread.values()) {
    list.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
    let taskEnd = -1;
    let extEnd = -1;
    for (const e of list) {
      const dur = (e.dur || 0) / 1000;
      const end = e.ts + (e.dur || 0);
      if (e.name === 'RunTask' && e.ts >= taskEnd) {
        r.busy += dur;
        taskEnd = end;
      }
      if (e.name === 'UpdateLayoutTree' || e.name === 'Layout') {
        r[e.name === 'Layout' ? 'layout' : 'style'] += dur;
        if (e.ts < extEnd) r.forced += dur;
      }
      if ((e.name === 'FunctionCall' || e.name === 'EvaluateScript') && isExt(e) && e.ts >= extEnd) {
        r.ext += dur;
        r.calls++;
        r.maxCall = Math.max(r.maxCall, dur);
        extEnd = end;
      }
    }
  }
  return r;
}

async function traceRun(context, scenario) {
  const page = await context.newPage();
  // Start on a github.com page so the scenario navigation stays in the same renderer process.
  await page.goto('https://github.com/acme/widgets/__blank');
  const cdp = await context.newCDPSession(page);
  const events = [];
  cdp.on('Tracing.dataCollected', (d) => events.push(...d.value));
  const complete = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline,disabled-by-default-devtools.timeline,toplevel,v8.execute,__metadata',
    transferMode: 'ReportEvents',
  });
  await page.goto(scenario.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await scenario.done(page);
  await page.waitForTimeout(scenario.live ? 1500 : 500);
  await cdp.send('Tracing.end');
  await complete;
  await page.close();
  return analyze(events);
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

async function runConfig(withExtension) {
  const { context, cleanup } = await launchWithExtension({ extension: withExtension });
  await context.route('https://github.com/acme/widgets/**', (route) => {
    const blank = route.request().url().endsWith('/__blank');
    route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: blank ? '<!doctype html><title>blank</title>' : fixture });
  });
  const out = {};
  try {
    for (const s of SCENARIOS) {
      if (s.live) await traceRun(context, s); // warm the HTTP cache so both configs see the same network
      out[s.name] = [];
      for (let i = 0; i < RUNS; i++) out[s.name].push(await traceRun(context, s));
    }
  } finally {
    await cleanup();
  }
  return out;
}

const fmt = (n) => (n >= 100 ? n.toFixed(0) : n.toFixed(1)).padStart(7);
console.log(`bench: ${RUNS} runs per scenario, medians in ms\n`);
const base = await runConfig(false);
const ext = await runConfig(true);
const report = {};
for (const s of SCENARIOS) {
  const m = (runs, k) => median(runs.map((r) => r[k]));
  const b = base[s.name];
  const x = ext[s.name];
  report[s.name] = { base: b, ext: x };
  console.log(`${s.name}: ${s.about}`);
  console.log('             busy   style  layout     ext  forced   calls  maxCall');
  console.log(`  without ${fmt(m(b, 'busy'))} ${fmt(m(b, 'style'))} ${fmt(m(b, 'layout'))}`);
  console.log(
    `  with    ${fmt(m(x, 'busy'))} ${fmt(m(x, 'style'))} ${fmt(m(x, 'layout'))} ${fmt(m(x, 'ext'))} ${fmt(m(x, 'forced'))} ${String(m(x, 'calls')).padStart(7)} ${fmt(m(x, 'maxCall'))}`
  );
  const over = m(x, 'busy') - m(b, 'busy');
  console.log(`  overhead ${over >= 0 ? '+' : ''}${over.toFixed(1)} ms busy (${((over / m(b, 'busy')) * 100).toFixed(1)}%)\n`);
}
if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify({ runs: RUNS, files: FILES, report }, null, 2));
