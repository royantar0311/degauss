// The PR Deslop pixel broom: a 16×16 sprite used for the toolbar icon (scripts/make-icons.mjs)
// and drawn as inline SVG on GitHub, in the popup and on the options page.
(function (root) {
  'use strict';

  const GRID = [
    '.KKKKKKKKKKKKKK.',
    'KBbBbBbBbBbBKHHK',
    'KbBCBbBCBbBKHHKK',
    'KBCWCBbBbBKHHKbK',
    'KbBCBbBbBKHHKbBK',
    'KBbBbBKKKHHKbBbK',
    'KbBbKKRRHHKbBbBK',
    'KKKKOSSRRKbBbBbK',
    'KSOOSSOORRKbBbBK',
    'KOOSSOOSSRKBBBBK',
    'KKSSOOSSOKBBCBBK',
    'KBKOOSSOOKBCWCBK',
    'KBBKSSOOKBBBCBBK',
    'KBBBKOOSKBBBBBBK',
    'KBBBBKSSKBBBBBBK',
    '.KKKKKKKKKKKKKK.',
  ];

  const COLORS = {
    K: '#1a1a2e', // ink outline
    B: '#7c3aed', // purple tile
    b: '#6d28d9', // purple dither
    H: '#ffb86b', // handle
    R: '#ff4f9a', // band
    S: '#ffd84d', // straw
    O: '#ff9a3c', // straw shade
    C: '#33d6ff', // sparkle
    W: '#ffffff', // sparkle centre
  };

  // Returns an <svg> element; same-colour runs in a row become one rect.
  function svg(size, doc) {
    doc = doc || document;
    const NS = 'http://www.w3.org/2000/svg';
    const el = doc.createElementNS(NS, 'svg');
    el.setAttribute('viewBox', '0 0 16 16');
    el.setAttribute('width', String(size));
    el.setAttribute('height', String(size));
    el.setAttribute('shape-rendering', 'crispEdges');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('class', 'deslop-broom');
    GRID.forEach((row, y) => {
      for (let x = 0; x < row.length; ) {
        const c = row[x];
        let end = x + 1;
        while (end < row.length && row[end] === c) end++;
        if (COLORS[c]) {
          const r = doc.createElementNS(NS, 'rect');
          r.setAttribute('x', String(x));
          r.setAttribute('y', String(y));
          r.setAttribute('width', String(end - x));
          r.setAttribute('height', '1');
          r.setAttribute('fill', COLORS[c]);
          el.appendChild(r);
        }
        x = end;
      }
    });
    return el;
  }

  root.PRDeslopBroom = { GRID, COLORS, svg };
})(typeof globalThis !== 'undefined' ? globalThis : this);
