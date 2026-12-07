// Renders extension/icons/icon{16,32,48,128}.png: node scripts/make-icons.mjs
import { chromium } from 'playwright';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const size of [16, 32, 48, 128]) {
  await page.setViewportSize({ width: size, height: size });
  const radius = Math.round(size * 0.22);
  const font = Math.round(size * 0.72);
  await page.setContent(`<!doctype html><html><body style="margin:0;background:transparent">
    <div style="width:${size}px;height:${size}px;border-radius:${radius}px;background:linear-gradient(135deg,#2da44e,#1a7f37);
      display:flex;align-items:center;justify-content:center;font-size:${font}px;line-height:1">🧹</div></body></html>`);
  await page.screenshot({ path: path.join(root, 'extension', 'icons', `icon${size}.png`), omitBackground: true });
}
await browser.close();
console.log('icons written');
