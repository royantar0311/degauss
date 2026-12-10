// Shared by the content script, popup and options page (loaded as a classic script).
// Exposes globalThis.PRDeslop with the defaults and the glob matcher.
(function (root) {
  'use strict';

  const DEFAULT_PATTERNS = ['*.spec.ts', '*.spec.tsx', '*.test.ts', '*.test.tsx'];

  const DEFAULT_SETTINGS = {
    enabled: true,
    patterns: DEFAULT_PATTERNS.join('\n'),
    // Replace GitHub's "X / Y files viewed" with a count that ignores hidden test files.
    replaceViewedCounter: true,
    // Click GitHub's "Viewed" toggle for hidden test files (only ones rendered on the page).
    autoMarkViewed: false,
    // Single file mode: what to do when GitHub lands on a hidden test file.
    // "skip" jumps on to the next non-test file in the direction of travel; "placeholder" just says so.
    singleFileMode: 'skip',
    // Retro collapse bar above long pull request descriptions (Conversation / Overview tab).
    descriptionAccordion: true,
    // Long descriptions start collapsed until you expand them (remembered per pull request).
    descriptionStartCollapsed: true,
    // Retro one-click Approve button (a lightning bolt) on every tab of a pull request.
    approveButton: true,
  };

  function escapeRegex(s) {
    return s.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }

  // Glob → RegExp. `*` and `?` never cross a slash, `**` spans any depth.
  // A pattern without a slash is matched against the file's basename.
  function globToRegExp(glob) {
    let g = glob.trim();
    if (g.startsWith('./')) g = g.slice(2);
    if (g.startsWith('/')) g = g.slice(1);
    let re = '';
    for (let i = 0; i < g.length; i++) {
      const c = g[i];
      if (c === '*') {
        if (g[i + 1] === '*') {
          const atSegmentStart = i === 0 || g[i - 1] === '/';
          const followedBySlash = g[i + 2] === '/';
          if (atSegmentStart && followedBySlash) {
            re += '(?:.*/)?'; // "**/" → zero or more directories
            i += 2;
          } else {
            re += '.*';
            i += 1;
          }
        } else {
          re += '[^/]*';
        }
      } else if (c === '?') {
        re += '[^/]';
      } else if (c === '{') {
        const close = g.indexOf('}', i);
        if (close === -1) {
          re += '\\{';
        } else {
          re += '(?:' + g.slice(i + 1, close).split(',').map(escapeRegex).join('|') + ')';
          i = close;
        }
      } else {
        re += escapeRegex(c);
      }
    }
    return new RegExp('^' + re + '$');
  }

  function parsePatterns(text) {
    return String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
  }

  // Returns a function path → boolean.
  function compileMatcher(patternText) {
    const compiled = [];
    for (const p of parsePatterns(patternText)) {
      try {
        compiled.push({ basename: !p.includes('/'), re: globToRegExp(p) });
      } catch (e) {
        // ignore invalid patterns
      }
    }
    return function isTestFile(path) {
      if (!path) return false;
      const base = path.slice(path.lastIndexOf('/') + 1);
      return compiled.some((c) => c.re.test(c.basename ? base : path));
    };
  }

  root.PRDeslop = { DEFAULT_PATTERNS, DEFAULT_SETTINGS, globToRegExp, parsePatterns, compileMatcher };
})(typeof globalThis !== 'undefined' ? globalThis : this);
