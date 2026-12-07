// Unit tests for the glob matcher (no browser needed): node test/unit.mjs
import assert from 'node:assert/strict';
import { PRDeslop } from './defaults.mjs';

const { compileMatcher, DEFAULT_PATTERNS } = PRDeslop;

const cases = [
  // [patterns, path, expected]
  [DEFAULT_PATTERNS, 'src/foo.spec.ts', true],
  [DEFAULT_PATTERNS, 'src/deep/a/b/Foo.test.tsx', true],
  [DEFAULT_PATTERNS, 'foo.test.ts', true],
  [DEFAULT_PATTERNS, 'src/foo.ts', false],
  [DEFAULT_PATTERNS, 'src/test.ts', false],
  [DEFAULT_PATTERNS, 'src/foo.test.js', false],
  [DEFAULT_PATTERNS, 'src/foo.spec.ts.snap', false],
  [['**/__snapshots__/**'], 'src/__snapshots__/foo.test.ts.snap', true],
  [['**/__snapshots__/**'], '__snapshots__/a.snap', true],
  [['**/__snapshots__/**'], 'src/snapshots/a.snap', false],
  [['test/**'], 'test/development/mcp-server/x.ts', true],
  [['test/**'], 'packages/test/x.ts', false],
  [['/test/*.ts'], 'test/x.ts', true],
  [['test/*.ts'], 'test/a/x.ts', false],
  [['**/*.e2e.ts'], 'e2e.ts', false],
  [['**/*.e2e.ts'], 'a/b/login.e2e.ts', true],
  [['*.{spec,test}.js'], 'a/b.spec.js', true],
  [['*.{spec,test}.js'], 'a/b.unit.js', false],
  [['fixture-?.json'], 'x/fixture-1.json', true],
  [['fixture-?.json'], 'x/fixture-12.json', false],
  [['# comment', '', '  *.snap  '], 'a/b.snap', true],
  [['packages/**/test/**'], 'packages/next/test/a.ts', true],
  [['packages/**/test/**'], 'packages/test/a.ts', true],
  [['packages/**/test/**'], 'packages/next/src/a.ts', false],
];

let failed = 0;
for (const [patterns, path, expected] of cases) {
  const isTest = compileMatcher(patterns.join('\n'));
  try {
    assert.equal(isTest(path), expected);
  } catch {
    failed++;
    console.error(`FAIL ${JSON.stringify(patterns)} ${path}: expected ${expected}`);
  }
}
if (failed) {
  console.error(`${failed} of ${cases.length} matcher cases failed`);
  process.exit(1);
}
console.log(`unit: ${cases.length} matcher cases passed`);
