// A big synthetic pull request in the shape of GitHub's signed-in React "Files changed" page (the
// same DOM facts as test/fixtures/new-ui.html), for benchmarking.
//
// The page renders the file tree and the first diffs, then adds the rest a batch per animation
// frame (like GitHub's progressive diff list), then toggles Viewed on some files, re-rendering each
// entry and the progress widget the way React replaces subtrees. It sets window.__benchDone at the end.
import crypto from 'node:crypto';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

export function makeFiles(n, testEvery = 3) {
  const files = [];
  for (let i = 0; files.length < n; i++) {
    const pkg = `packages/pkg${i % 12}`;
    const area = ['core', 'render', 'router', 'forms', 'http', 'util'][Math.floor(i / 12) % 6];
    const name = `module${i}`;
    files.push(`${pkg}/src/${area}/${name}.ts`);
    if (i % testEvery === 0 && files.length < n) {
      // Tests sit next to the code or in a __tests__ folder of their own.
      files.push(i % 2 ? `${pkg}/src/${area}/${name}.spec.ts` : `${pkg}/src/${area}/__tests__/${name}.test.tsx`);
    }
  }
  return files.map((path) => ({ path, sha: sha(path) }));
}

export function bigPrHtml({ files = 1000, lines = 20, batch = 25, toggles = 30 } = {}) {
  const data = makeFiles(files);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Bench: big pull request</title>
<style>
  body { font: 14px -apple-system, sans-serif; margin: 0; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  header { display: flex; gap: 12px; align-items: center; padding: 8px 16px; border-bottom: 1px solid #ddd; position: sticky; top: 0; background: #fff; z-index: 2; }
  .layout { display: flex; gap: 16px; padding: 16px; }
  .sidebar { width: 300px; flex-shrink: 0; position: sticky; top: 50px; height: calc(100vh - 70px); display: flex; flex-direction: column; gap: 8px; }
  .tree-scroll { flex: 1; min-height: 0; overflow-y: auto; border: 1px solid #ddd; }
  ul[role="tree"], ul[role="group"] { list-style: none; margin: 0; padding-left: 12px; }
  .main { flex: 1; min-width: 0; }
  .PullRequestDiffsList-module__diffEntry--Xy12a { border: 1px solid #ddd; border-radius: 6px; margin-bottom: 16px; }
  [data-diff-header-wrapper] { display: flex; justify-content: space-between; padding: 8px; background: #f6f8fa; }
  table { border-collapse: collapse; width: 100%; font: 12px monospace; }
  td.num { width: 40px; color: #888; text-align: right; padding: 0 6px; }
  .pl-k { color: #cf222e; } .pl-s { color: #0a3069; } .pl-v { color: #953800; }
</style></head>
<body><div id="app"></div>
<script>
const files = ${JSON.stringify(data)};
const LINES = ${lines}, BATCH = ${batch}, TOGGLES = ${toggles};
const viewed = new Set();
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function treeHtml() {
  const root = { children: new Map() };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    parts.forEach((part, i) => {
      if (!node.children.has(part)) node.children.set(part, { path: parts.slice(0, i + 1).join('/'), file: i === parts.length - 1 ? f : null, children: new Map() });
      node = node.children.get(part);
    });
  }
  const render = (node, level) => node.file
    ? '<li role="treeitem" id="' + esc(node.path) + '" aria-level="' + level + '"><div class="TreeView-item-content"><a href="#diff-' + node.file.sha + '">' + esc(node.path.split('/').pop()) + '</a></div></li>'
    : '<li role="treeitem" id="' + esc(node.path) + '" aria-level="' + level + '" aria-expanded="true"><div class="TreeView-item-content">' + esc(node.path.split('/').pop()) + '/</div><ul role="group">' + [...node.children.values()].map((c) => render(c, level + 1)).join('') + '</ul></li>';
  return '<ul role="tree" aria-label="File Tree">' + [...root.children.values()].map((c) => render(c, 1)).join('') + '</ul>';
}

function entryHtml(f) {
  const h = f.sha, hid = 'heading-' + h.slice(0, 10), v = viewed.has(h);
  let rows = '';
  for (let i = 1; i <= LINES; i++) {
    rows += '<tr><td class="num" id="diff-' + h + 'L' + i + '">' + i + '</td><td class="num">' + i + '</td><td class="code">+ <span class="pl-k">const</span> <span class="pl-v">value' + i + '</span> = <span class="pl-s">"' + esc(f.path) + '"</span>;</td></tr>';
  }
  return '<div class="PullRequestDiffsList-module__diffEntry--Xy12a"><div role="region" id="diff-' + h + '" aria-labelledby="' + hid + '">' +
    '<div data-diff-header-wrapper class="DiffFileHeader-module__container--a1"><h3 id="' + hid + '" class="DiffFileHeader-module__path--q1"><a href="#diff-' + h + '">' + esc(f.path) + '</a></h3>' +
    '<span><button type="button" aria-label="Comment on file">💬</button><button type="button" aria-label="More options">…</button>' +
    '<button type="button" aria-pressed="' + v + '" class="MarkAsViewedButton-module__x" data-sha="' + h + '">' + (v ? 'Viewed' : 'Not Viewed') + '</button></span></div>' +
    '<table><tbody>' + rows + '</tbody></table></div></div>';
}

function headerHtml() {
  return '<a href="#">Conversation</a><a href="#">Files changed</a><div class="toolbar-progress"><div class="ViewedFileProgress-module__ProgressContainer--h7"><span>' + viewed.size + ' / ' + files.length + '</span></div><span class="sr-only">' + viewed.size + ' of ' + files.length + ' files viewed</span></div><button type="button">Review changes</button>';
}

const app = document.getElementById('app');
app.innerHTML = '<header>' + headerHtml() + '</header><div class="layout"><nav class="sidebar"><input type="text" aria-label="Filter files"><div class="tree-scroll">' + treeHtml() + '</div></nav><div class="main"><div data-testid="progressive-diffs-list"></div></div></div>';
const list = app.querySelector('[data-testid="progressive-diffs-list"]');

let next = 0;
function loadBatch() {
  const end = Math.min(files.length, next + BATCH);
  let html = '';
  for (; next < end; next++) html += entryHtml(files[next]);
  list.insertAdjacentHTML('beforeend', html);
  if (next < files.length) requestAnimationFrame(loadBatch);
  else setTimeout(toggle, 50, 0);
}

// Viewed toggles on non-test files near the top: React replaces the entry and the progress widget.
function toggle(i) {
  if (i >= TOGGLES) { window.__benchDone = true; return; }
  const f = files.filter((f) => !/\\.(spec|test)\\./.test(f.path))[i];
  viewed.add(f.sha);
  const region = document.getElementById('diff-' + f.sha);
  region.parentElement.outerHTML = entryHtml(f);
  document.querySelector('header').innerHTML = headerHtml();
  setTimeout(toggle, 30, i + 1);
}
requestAnimationFrame(loadBatch);
</script></body></html>`;
}
