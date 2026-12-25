#!/usr/bin/env node
/**
 * Admin Console responsive & overflow E2E smoke test (1440px desktop & 390px mobile).
 * Spawns `vite preview` automatically unless CONSOLE_URL is provided.
 */
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const externalUrl = process.env.CONSOLE_URL;
const port = 4173;
const url = externalUrl ?? `http://127.0.0.1:${port}/`;

let server;
async function startPreview() {
  if (externalUrl) return;
  server = spawn('npx', ['vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    stdio: 'pipe',
  });
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('Admin preview server failed to start on ' + url);
}

const viewports = [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'android-360', width: 360, height: 800 },
  { name: 'compact-320', width: 320, height: 568 },
];

await startPreview();
const browser = await chromium.launch();
try {
  for (const vp of viewports) {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', err => errors.push('pageerror: ' + err.message));
    page.on('console', msg => {
      if (msg.type() === 'error') errors.push('console.error: ' + msg.text());
    });

    await page.goto(url, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    const metrics = await page.evaluate(() => ({
      title: document.title,
      textLen: (document.body.innerText || '').trim().length,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      hasRoot: Boolean(document.querySelector('#root')?.children.length),
    }));

    assert.ok(metrics.hasRoot && metrics.textLen > 20, `${vp.name}: app did not render content`);
    assert.ok(
      metrics.scrollWidth <= metrics.innerWidth + 1,
      `${vp.name}: horizontal overflow (${metrics.scrollWidth}px > ${metrics.innerWidth}px)`,
    );
    assert.equal(errors.length, 0, `${vp.name}: runtime errors: ${errors.join('; ')}`);

    console.log(`SMOKE_OK ${vp.name} (${vp.width}x${vp.height}): scrollWidth=${metrics.scrollWidth}, errors=0`);
    await context.close();
  }
} finally {
  await browser.close();
  if (server) server.kill('SIGKILL');
}
process.exit(0);
