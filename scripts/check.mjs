import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright-core';
import { buildPackages } from './build.mjs';
import { startPreview } from './dev.mjs';
import { seedFixture } from '../test/fixture.mjs';

execFileSync(process.execPath, ['--test', 'test/core.test.mjs', 'test/analytics.test.mjs'], { stdio: 'inherit' });
const packages = await buildPackages({ vsix: true });
const fixture = await mkdtemp(join(tmpdir(), 'opentoken-e2e-'));
const dataRoot = join(fixture, 'data');
const client = new Client({ name: 'opentoken-verification', version: '0.1.0' });
let preview, browser;
try {
  const service = await seedFixture(dataRoot, +new Date('2026-12-07T12:00:00Z'));
  const mcpFixture = join(fixture, 'mcp');
  const transport = new StdioClientTransport({
    command: process.execPath, args: [join(packages.codex, 'server.cjs')], env: {
      OPENTOKEN_HOME: mcpFixture, CODEX_HOME: join(fixture, 'empty'),
    },
  });
  await client.connect(transport);
  console.log('MCP stdio initialized.');
  const { tools } = await client.listTools();
  const open = tools.find((tool) => tool.name === 'opentoken_open');
  assert.equal(open._meta['openai/ui'].entrypoints[0].type, 'global');
  assert.deepEqual(tools.find((tool) => tool.name === 'opentoken_snapshot')._meta.ui.visibility, ['app']);
  const result = await client.readResource({ uri: open._meta.ui.resourceUri });
  assert.match(result.contents[0].text, /Usage overview/);
  const live = await client.callTool({ name: 'opentoken_snapshot', arguments: { days: 7 } }, undefined, { timeout: 15_000 });
  assert.equal(live.structuredContent.totals.tokens, 0);
  console.log('Verified installed-layout MCP tools, sidebar metadata, UI resource and read-only live access.');

  const browsers = [
    process.env.OPENTOKEN_BROWSER,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/chromium',
  ].filter((candidate) => candidate && existsSync(candidate));
  assert.ok(browsers.length, 'Set OPENTOKEN_BROWSER to an installed Chromium browser.');
  preview = await startPreview(0, service);
  const crossOrigin = await fetch(preview.url + '/api/snapshot', {
    method: 'POST', headers: { origin: 'https://example.com', 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(crossOrigin.status, 403);
  let launchError;
  for (const executablePath of new Set(browsers)) {
    try {
      browser = await chromium.launch({ executablePath, headless: true, timeout: 15000 });
      break;
    } catch (error) { launchError = error; }
  }
  if (!browser) throw launchError;
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(preview.url);
  await page.getByRole('heading', { name: 'Token outcomes' }).waitFor();
  await page.evaluate(() => document.fonts.ready);
  assert.ok(await page.locator('.plot').evaluate((plot) => {
    const baseline = plot.getBoundingClientRect().bottom;
    return [...plot.querySelectorAll('.bands')].every((bar) => Math.abs(baseline - bar.getBoundingClientRect().bottom) <= 1);
  }), 'Token bars share the zero baseline.');
  await page.screenshot({ path: join(packages.dist, 'opentoken-preview.png'), fullPage: true });
  const tasks = page.getByRole('button', { name: 'Refactor billing event ingestion' });
  await tasks.click();
  await page.getByRole('dialog').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('dialog').count(), 0);
  await tasks.click();
  await page.getByLabel('Task name').fill('Billing event ingestion reviewed');
  await page.getByRole('dialog').getByLabel('Task review').selectOption('waste');
  await page.getByRole('button', { name: 'Save review' }).click();
  await page.getByRole('button', { name: 'Billing event ingestion reviewed' }).waitFor();
  await page.getByRole('button', { name: '30 days' }).click();
  await page.getByText('Usage per 5 days by assessment').waitFor();
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('heading', { name: 'GitHub activity', exact: true }).waitFor();
  assert.ok(await page.getByRole('columnheader', { name: 'Linked tokens' }).isVisible());
  await page.getByRole('button', { name: 'Engineers' }).click();
  await page.getByRole('heading', { name: 'Output by engineer' }).waitFor();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await page.getByRole('button', { name: '7 days' }).click();
  await page.getByText('Daily usage by assessment').waitFor();
  await page.setViewportSize({ width: 320, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.screenshot({ path: join(packages.dist, 'opentoken-sidebar.png'), fullPage: true });
  await page.getByRole('combobox', { name: 'Repository', exact: true }).selectOption('lumen/platform');
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await page.getByRole('button', { name: 'Billing event ingestion reviewed' }).count(), 0);
  assert.deepEqual(errors, []);
  console.log('Verified browser dashboard, 320px sidebar layout, filtering, review and reporting flows.');
  assert.ok(existsSync(join(packages.dist, 'open-token-0.1.0.vsix')));
} finally {
  await browser?.close();
  preview?.server.close();
  await client.close();
  await rm(fixture, { recursive: true, force: true });
}
