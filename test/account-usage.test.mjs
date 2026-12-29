import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountReport } from '../src/account.mjs';
import { createService } from '../src/service.mjs';

// Local midnight has passed, UTC midnight has not.
const now = Date.parse('2026-12-28T23:20:00Z');
const history = (buckets, accountId = 'one') => accountReport({ accountId }, {
  summary: { lifetimeTokens: 12_000_000_000 },
  dailyUsageBuckets: buckets?.map(([startDate, tokens]) => ({ startDate, tokens })),
}, now);

async function setup(t, read) {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-account-'));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = root;
  t.after(async () => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    await rm(root, { recursive: true, force: true });
  });
  const sessions = join(root, 'sessions');
  await mkdir(sessions);
  const usage = (response_id, at, input_tokens) => ({
    type: 'token_usage_record', timestamp: new Date(at).toISOString(),
    payload: { response_id, usage: { input_tokens, output_tokens: 1 } },
  });
  await writeFile(join(sessions, 'records.jsonl'), [
    { type: 'session_meta', payload: { id: 'first', creator_account_id: 'one', cwd: 'Project' } },
    usage('old', now - 2 * 86400000, 999), usage('yesterday', now - 7200000, 599),
    usage('today', now - 30000, 39), usage('future', now + 60000, 70),
    { type: 'session_meta', payload: { id: 'second', creator_account_id: 'two' } },
    usage('different-login', now - 10000, 199),
  ].map(item => JSON.stringify(item)).join('\n'));
  const service = createService({ root, clock: () => now, accountReader: read });
  await service.configure({ timezone: 'Africa/Johannesburg' });
  await service.ingest(['Codex', 'Another editor'].map(source => ({
    id: 'import', at: now, source, type: 'usage', input: 80, engineer: 'Other',
  })));
  return service;
}

test('Signed-in history wins, including zeros and lower values. Only absent today uses matching Codex sessions', async t => {
  let account = history([['2026-12-23', 8], ['2026-12-26', 0], ['2026-12-28', 5], ['2026-12-30', 300]]);
  const service = await setup(t, () => account);
  const week = await service.dashboard();
  assert.deepEqual(week.daily.map(d => d.tokens), [8, null, null, 0, null, 5, 40]);
  assert.deepEqual(week.daily.map(d => d.localTokens), [0, 0, 0, 0, 1000, 600, 400]);
  assert.equal(week.totals.tokens, 53);
  assert.equal(week.dailySummary.tokens, 53);
  assert.equal(week.totals.localTokens, 2000);
  assert.equal(week.models.reduce((sum, m) => sum + m.tokens, 0), 2000);
  assert.equal(week.tokenUsage.remoteDays, 3);
  assert.equal(week.tokenUsage.missingDays, 3);
  assert.match(week.tokenUsage.label, /Local today.*4\/7 days/);
  assert.equal((await service.dashboard({ days: 1, source: 'Codex' })).totals.tokens, 40);
  account = history([['2026-12-29', 0]]);
  const today = await service.dashboard({ days: 1, refresh: true });
  assert.equal(today.totals.tokens, 0);
  assert.equal(today.daily[0].tokenSource, 'account');
  assert.equal(today.tokenUsage.localToday, false);
  account = history([['2026-12-29', 9]]);
  assert.equal((await service.dashboard({ days: 1, refresh: true })).totals.tokens, 9);
  account = history([], 'two');
  assert.equal((await service.dashboard({ days: 1, refresh: true })).totals.tokens, 200);
});

test('A slow or offline account cannot substitute local history, mix accounts or leak the previous login', async t => {
  let resolve;
  let response = new Promise(done => { resolve = done; });
  const service = await setup(t, () => response);
  const preview = await service.dashboard({ preview: true });
  assert.equal(preview.accountPending, true);
  assert.equal(preview.totals.tokens, null);
  assert.ok(preview.daily.every(day => day.tokens === null));
  resolve(history([['2026-12-29', 3]]));
  assert.equal((await service.dashboard({ reuse: true })).totals.tokens, 3);
  response = null;
  const offline = await service.dashboard({ refresh: true });
  assert.equal(offline.totals.tokens, null);
  assert.equal(offline.accountPending, false);
  assert.equal(offline.tokenUsage.missingDays, 7);
  assert.equal(offline.totals.localTokens, 2000);
  assert.equal((await service.dashboard({ preview: true })).accountPending, false);
});

test('Local breakdown filters never allocate the entire account to a source, person or project', async t => {
  const service = await setup(t, () => history([['2026-12-29', 123456]]));
  for (const [filter, tokens] of [[{ source: 'Another editor' }, 80], [{ engineer: 'Other' }, 160],
    [{ project: 'local:project' }, 1640], [{ repo: 'unknown/repo' }, 0]]) {
    const result = await service.dashboard(filter);
    assert.equal(result.tokenUsage.scope, 'local');
    assert.equal(result.totals.tokens, tokens);
    assert.equal(result.dailySummary.localTokens, tokens);
    assert.equal(result.dailySummary.tokens, tokens);
  }
});

test('Remote dates keep their calendar key and repeated buckets are counted once', () => {
  const account = history([['2026-12-27', 700], ['2026-12-27T23:50:00-06:00', 480],
    ['2026-12-28', -1], ['2026-12-28', null], ['2026-12-29', Number.MAX_SAFE_INTEGER + 1],
    ['2026-02-30', 100], ['2026-12-26suffix', 500]]);
  assert.deepEqual(account.daily, [{ date: '2026-12-27', tokens: 480 }]);
  assert.equal(account.lifetime, 12_000_000_000);
  assert.doesNotMatch(JSON.stringify(account), /accountId|accountKey|"one"/);
});
