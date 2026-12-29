import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { chromium } from 'playwright-core';
import { buildPackages } from './build.mjs';
import { startPreview } from './dev.mjs';
import { withTokenUsage } from '../src/account.mjs';
import { seedFixture } from '../test/fixture.mjs';

const tests = (await readdir('test')).filter(name => name.endsWith('.test.mjs')).map(name => join('test', name));
execFileSync(process.execPath, ['--test', ...tests], { stdio: 'inherit' });
const packages = await buildPackages({ vsix: true });
const fixture = await mkdtemp(join(tmpdir(), 'opentoken-e2e-'));
const dataRoot = join(fixture, 'data');
const client = new Client({ name: 'opentoken-verification', version: '0.9.0' });
let preview, browser;
try {
  const service = await seedFixture(dataRoot, +new Date('2026-12-07T12:00:00Z'));
  const week = await service.dashboard({ days: 7 });
  const accountWeek = week.account.daily.filter(day => week.dates.includes(day.date));
  const reported = accountWeek.reduce((sum, day) => sum + day.tokens, 0);
  assert.notEqual(reported, week.totals.localTokens);
  const amount = value => value.toLocaleString('en');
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
  assert.match(result.contents[0].text, /Productivity/);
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
  assert.equal(await page.locator('.gauge b').textContent(), '62%');
  assert.equal(await page.locator('.token-line strong').getAttribute('title'), amount(reported));
  assert.match(await page.locator('.token-source').textContent(), /Codex · All devices/);
  assert.equal(await page.locator('.trace i').count(), 7);
  assert.equal(await page.locator('.trace .gap').count(), 0);
  assert.match(await page.locator('.scope').textContent(), /578.3M.*18d/);
  assert.match(await page.locator('.stat').nth(1).textContent(), /Median turn.*first token/);
  assert.match(await page.locator('.signal').last().textContent(), /files.*PR commits/);
  await page.getByRole('button', { name: 'Today' }).click();
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await page.locator('.token-line strong').getAttribute('title'), amount(accountWeek.at(-1).tokens));
  assert.equal(await page.locator('.trace').count(), 0, 'No local hourly series under the account total.');
  assert.equal(await page.locator('.stat strong').first().textContent(), '2');
  await page.locator('#source').selectOption('Cursor');
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.match(await page.locator('.token-source').textContent(), /Local/i);
  assert.equal(await page.locator('.trace i').count(), 13);
  await page.locator('#source').selectOption('');
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  await page.locator('[data-page="usage"]').click();
  assert.equal(await page.locator('.mix .stick').count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Previous day' }).isDisabled(), true);
  await page.locator('[data-page="overview"]').click();
  await page.getByRole('button', { name: '7 days' }).click();
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await page.locator('.work-plot .column').count(), 7);
  assert.equal(await page.locator('.work-plot .merged').count(), 7);
  await page.locator('.column').first().focus();
  assert.match(await page.locator('.day-note').textContent(), /tasks.*merged.*tokens/);
  await page.screenshot({ path: join(packages.dist, 'opentoken-preview.png'), fullPage: true });
  await page.locator('[data-page="usage"]').click();
  assert.equal(await page.locator('.token-line strong').getAttribute('title'), amount(reported));
  assert.ok((await page.locator('.mix .panel-head p').textContent()).includes(amount(week.totals.localTokens) + ' local tokens'));
  assert.equal(await page.locator('.mix .stick').count(), 7);
  assert.equal(await page.locator('.mix .band').count(), 21);
  assert.equal(await page.locator('.cache-rate strong').textContent(), '56%');
  assert.equal(await page.locator('.histogram > div').count(), 5);
  assert.match(await page.locator('.histogram > div').last().textContent(), /16\.4%/);
  assert.match(await page.locator('.models p').textContent(), /88\.3% of tokens priced/);
  assert.match(await page.locator('.sizes').textContent(), /10 of 10/);
  assert.equal(await page.locator('.model-row').count(), 3);
  assert.match(await page.locator('.model-row').filter({ hasText: 'Cursor model' }).textContent(), /Partial/);
  await page.screenshot({ path: join(packages.dist, 'opentoken-usage-editor.png'), fullPage: true });
  await page.getByRole('button', { name: 'Previous day' }).click();
  assert.match(await page.locator('.day-note').textContent(), /6 Dec/);
  await page.locator('.mix .stick').last().focus();
  await page.keyboard.press('ArrowLeft');
  assert.match(await page.locator('.day-note').textContent(), /6 Dec.*1,230,000 tokens.*other input.*cached input.*output/);
  await page.keyboard.press('Home');
  assert.match(await page.locator('.day-note').textContent(), /1 Dec/);
  await page.locator('#source').selectOption('GitHub');
  await page.getByText(/No token usage for this selection/).waitFor();
  await page.locator('#source').selectOption('');
  await page.locator('.cache-rate').waitFor();
  await page.locator('[data-page="overview"]').click();
  await page.locator('.review-next').click();
  assert.equal(await page.getByLabel('Task name').inputValue(), 'Review retry edge cases');
  await page.keyboard.press('Escape');
  await page.getByRole('combobox', { name: 'Engineer', exact: true }).selectOption('mira-chen');
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await page.locator('.stat strong').first().textContent(), '4');
  assert.match(await page.locator('.token-source').textContent(), /Local/i);
  await page.locator('#engineer').selectOption('');
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  await page.locator('#metric').selectOption('cost');
  assert.equal(await page.locator('.column .merged').count(), 0);
  await page.locator('#metric').selectOption('tokens');
  assert.ok(await page.locator('.plot').evaluate((plot) => {
    const baseline = plot.getBoundingClientRect().bottom;
    return [...plot.querySelectorAll('.bands')].every((bar) => Math.abs(baseline - bar.getBoundingClientRect().bottom) <= 1);
  }), 'Token bars share the zero baseline.');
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
  await page.locator('[data-page="usage"]').click();
  assert.equal(await page.locator('.mix .stick').count(), 30);
  await page.getByRole('button', { name: 'Tasks', exact: true }).click();
  await page.getByRole('heading', { name: 'GitHub activity', exact: true }).waitFor();
  assert.ok(await page.getByRole('columnheader', { name: 'Linked tokens' }).isVisible());
  await page.getByRole('button', { name: 'Engineers' }).click();
  await page.getByRole('heading', { name: 'Output by engineer' }).waitFor();
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await page.getByRole('button', { name: '7 days' }).click();
  await page.getByText('Daily usage by assessment').waitFor();
  await page.locator('#metric').selectOption('work');
  await page.setViewportSize({ width: 320, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.screenshot({ path: join(packages.dist, 'opentoken-sidebar.png'), fullPage: true });
  await page.getByRole('combobox', { name: 'Project', exact: true }).selectOption('repo:lumen/platform');
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await page.getByRole('button', { name: 'Billing event ingestion reviewed' }).count(), 0);
  await page.getByRole('button', { name: 'Sources', exact: true }).click();
  await page.getByRole('button', { name: 'Connect GitHub' }).waitFor();
  assert.equal(await page.getByLabel('GitHub repositories').count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  const editor = await readFile(join(packages.vscode, 'dashboard.html'), 'utf8');
  assert.ok(!editor.includes('ui/initialize') && result.contents[0].text.includes('ui/initialize'));
  const sidebar = await browser.newPage({ viewport: { width: 320, height: 900 } });
  sidebar.on('pageerror', error => errors.push(error.message));
  await sidebar.exposeFunction('readSnapshot', async input => service.dashboard(input));
  await sidebar.addInitScript(() => {
    window.acquireVsCodeApi = () => ({
      async postMessage(message) {
        if (message.action !== 'snapshot') throw Error('Unexpected editor operation');
        window.postMessage({ request: message.request, result: await window.readSnapshot(message.input) }, '*');
      },
    });
  });
  await sidebar.route(preview.url + '/editor', route => route.fulfill({ contentType: 'text/html', body: editor }));
  await sidebar.goto(preview.url + '/editor');
  await sidebar.getByRole('heading', { name: 'Tasks by project' }).waitFor();
  assert.equal(await sidebar.locator('.token-line strong').getAttribute('title'), amount(reported));
  assert.equal(await sidebar.locator('.gauge b').textContent(), '62%');
  assert.equal(await sidebar.evaluate(() => document.documentElement.scrollWidth), 320);
  await sidebar.locator('[data-page="usage"]').click();
  assert.equal(await sidebar.evaluate(() => document.documentElement.scrollWidth), 320);
  await sidebar.screenshot({ path: join(packages.dist, 'opentoken-usage-sidebar.png'), fullPage: true });
  await sidebar.getByRole('button', { name: '90 days' }).click();
  await sidebar.locator('.mix .stick').nth(89).waitFor();
  assert.equal(await sidebar.evaluate(() => document.documentElement.scrollWidth), 320);
  await sidebar.locator('.mix .stick').last().focus();
  await sidebar.keyboard.press('Home');
  assert.equal(await sidebar.locator('.mix-scroll').evaluate(el => el.scrollLeft), 0);
  await sidebar.locator('[data-page="overview"]').click();
  await sidebar.getByRole('button', { name: '7 days' }).click();
  await sidebar.waitForFunction(() => !document.querySelector('#refresh').disabled);
  await sidebar.locator('#engineer').selectOption('jay-okafor');
  await sidebar.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await sidebar.locator('.stat strong').first().textContent(), '3');
  assert.equal(await sidebar.evaluate(() => document.documentElement.scrollWidth), 320);
  await sidebar.close();

  // The same local rows must never fill a gap or replace an account zero.
  const local = await service.dashboard({ days: 7, source: 'Cursor' });
  let daily = [{ date: week.dates[1], tokens: 0 }, { date: week.dates[3], tokens: 7 }];
  await page.route('**/api/snapshot', route => {
    const account = { ...week.account, daily };
    const json = withTokenUsage({ ...local, account }, { account, accountScope: true });
    return route.fulfill({ json });
  });
  await page.goto(preview.url);
  await page.locator('.token-line').waitFor();
  assert.equal(await page.locator('.token-line strong').textContent(), '7');
  assert.equal(await page.locator('.trace .gap').count(), 5);
  assert.equal(await page.locator('.trace circle').count(), 2);
  assert.equal(await page.locator('.trace polyline').count(), 0);
  assert.match(await page.locator('.trace i').nth(1).getAttribute('title'), /0 tokens · Codex/);
  daily = [];
  await page.locator('#refresh').click();
  await page.waitForFunction(() => !document.querySelector('#refresh').disabled);
  assert.equal(await page.locator('.token-line strong').textContent(), '—');
  assert.equal(await page.locator('.trace').count(), 0);
  assert.deepEqual(errors, []);
  console.log('Verified browser dashboard, 320px sidebar layout, filtering, review and reporting flows.');
  assert.ok(existsSync(join(packages.dist, 'open-token-0.9.0.vsix')));
} finally {
  await browser?.close();
  preview?.server.close();
  await client.close();
  await rm(fixture, { recursive: true, force: true });
}
