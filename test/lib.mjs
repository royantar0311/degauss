// Shared helpers: launch Chromium with the unpacked extension loaded.
import { chromium } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const EXTENSION = path.join(ROOT, 'extension');

// extension: false launches the same browser without it (the benchmark's baseline).
export async function launchWithExtension({ headless = process.env.HEADED ? false : true, extension = true } = {}) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-deslop-profile-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium', // full Chromium (new headless) supports extensions; the headless shell does not
    headless,
    viewport: { width: 1400, height: 900 },
    args: extension ? [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`] : [],
  });
  // The extension has no service worker, so read its id from chrome.management.
  const extensionId = extension ? await getExtensionId(context) : null;
  const cleanup = async () => {
    await context.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  };
  return { context, extensionId, cleanup };
}

async function getExtensionId(context) {
  const page = await context.newPage();
  await page.goto('chrome://extensions');
  const id = await page.evaluate(async () => {
    const items = await new Promise((r) => chrome.management.getAll(r));
    const me = items.find((e) => e.name === 'Degauss');
    return me && me.id;
  });
  await page.close();
  if (!id) throw new Error('Degauss extension did not load');
  return id;
}

// Writes settings through the extension's own options page (chrome.storage.sync).
export async function setSettings(context, extensionId, values) {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/src/options.html`);
  await page.evaluate((v) => new Promise((r) => chrome.storage.sync.set(v, r)), values);
  await page.close();
}

export function check(cond, message) {
  if (!cond) throw new Error(`Assertion failed: ${message}`);
  console.log(`  ✓ ${message}`);
}

export async function waitFor(page, fn, arg, message, timeout = 8000) {
  try {
    await page.waitForFunction(fn, arg, { timeout, polling: 100 });
    console.log(`  ✓ ${message}`);
  } catch (e) {
    throw new Error(`Timed out: ${message}`);
  }
}
