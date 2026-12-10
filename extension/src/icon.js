// The Degauss pixel icon: a 16×16 beige CRT monitor with a wobbling rainbow on the screen (the
// colour blotches a degauss button clears). Used for the toolbar icon (scripts/make-icons.mjs) and
// drawn as inline SVG on GitHub.
(function (root) {
  'use strict';

  const GRID = [
    '.KKKKKKKKKKKKKK.',
    'KEEEEEEEEEEEEEEK',
    'KEERDDDDDDRRDEEK',
    'KEOORRDDRROORREK',
    'KESSOORROOSSOOEK',
    'KEGGSSOOSSGGSSEK',
    'KECCGGSSGGCCGGEK',
    'KEPPCCGGCCPPCCEK',
    'KEDDPPCCPPDDPPEK',
    'KEDDDDPPDDDDDDEK',
    'KEEDDDDDDDDDDEEK',
    'KEEEEEEEEEEEEGEK',
    '.KKKKKKKKKKKKKK.',
    '......KeeK......',
    '...KEEEEEEEEK...',
    '...KKKKKKKKKK...',
  ];

  const COLORS = {
    K: '#1a1a2e', // ink outline
    E: '#e6dcc0', // beige case
    e: '#b9ab86', // case shade (neck)
    D: '#14112b', // screen
    W: '#ffffff', // glare
    R: '#ff4f9a', // rainbow: pink
    O: '#ff9a3c', // orange
    S: '#ffd84d', // yellow
    G: '#36e27a', // green (also the power light)
    C: '#33d6ff', // cyan
    P: '#7c3aed', // purple
  };

  // Draws any pixel grid as an <svg> `height` px tall; same-colour runs in a row become one rect.
  function draw(grid, colors, height, doc) {
    doc = doc || document;
    const NS = 'http://www.w3.org/2000/svg';
    const w = grid[0].length;
    const h = grid.length;
    const el = doc.createElementNS(NS, 'svg');
    el.setAttribute('viewBox', `0 0 ${w} ${h}`);
    el.setAttribute('width', String(Math.round((height * w) / h)));
    el.setAttribute('height', String(height));
    el.setAttribute('shape-rendering', 'crispEdges');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('class', 'deslop-icon');
    grid.forEach((row, y) => {
      for (let x = 0; x < row.length; ) {
        const c = row[x];
        let end = x + 1;
        while (end < row.length && row[end] === c) end++;
        if (colors[c]) {
          const r = doc.createElementNS(NS, 'rect');
          r.setAttribute('x', String(x));
          r.setAttribute('y', String(y));
          r.setAttribute('width', String(end - x));
          r.setAttribute('height', '1');
          r.setAttribute('fill', colors[c]);
          el.appendChild(r);
        }
        x = end;
      }
    });
    return el;
  }

  // The CRT icon.
  const svg = (size, doc) => draw(GRID, COLORS, size, doc);

  root.PRDeslopIcon = { GRID, COLORS, svg, draw };
})(typeof globalThis !== 'undefined' ? globalThis : this);
