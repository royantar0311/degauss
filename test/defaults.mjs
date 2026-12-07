// The extension's defaults, read from extension/src/patterns.js.
import fs from 'node:fs';
import vm from 'node:vm';

const ctx = {};
vm.runInNewContext(fs.readFileSync(new URL('../extension/src/patterns.js', import.meta.url), 'utf8'), ctx);
export const PRDeslop = ctx.PRDeslop;
export const DEFAULTS = ctx.PRDeslop.DEFAULT_SETTINGS;
