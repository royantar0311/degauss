// Renders extension/icons/icon{16,32,48,128}.png from the pixel broom in extension/src/broom.js:
// node scripts/make-icons.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ctx = {};
vm.runInNewContext(fs.readFileSync(path.join(root, 'extension/src/broom.js'), 'utf8'), ctx);
const { GRID, COLORS } = ctx.PRDeslopBroom;

const browser = await chromium.launch();
const page = await browser.newPage();
for (const size of [16, 32, 48, 128]) {
  const dataUrl = await page.evaluate(
    ({ GRID, COLORS, size }) => {
      const scale = size / 16;
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const g = canvas.getContext('2d');
      GRID.forEach((row, y) =>
        [...row].forEach((c, x) => {
          if (!COLORS[c]) return;
          g.fillStyle = COLORS[c];
          g.fillRect(x * scale, y * scale, scale, scale);
        })
      );
      return canvas.toDataURL('image/png');
    },
    { GRID: [...GRID], COLORS: { ...COLORS }, size }
  );
  fs.writeFileSync(path.join(root, 'extension', 'icons', `icon${size}.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
}
await browser.close();
console.log('icons written');
