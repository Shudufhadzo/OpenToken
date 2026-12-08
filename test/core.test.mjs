import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseCodex } from '../src/codex.mjs';
import { taskKey, fromOtlp, normalizeEvent } from '../src/events.mjs';
import { readGitHub } from '../src/github.mjs';
import { summarize } from '../src/metrics.mjs';
import { createService } from '../src/service.mjs';

const at = '2026-12-07T09:15:00.000Z';
const row = (type, payload, timestamp = at) => JSON.stringify({ type, timestamp, payload });
const event = (type, extra) => row('event_msg', { type, ...extra });
const usage = (input_tokens, cached_input_tokens, output_tokens) => ({ input_tokens, cached_input_tokens, output_tokens });
const context = (turn_id, rest = {}) => row('turn_context', { turn_id, model: 'gpt-6.2-sol', ...rest });

test('modern Codex rollouts track each response once and retain completion identifiers', async () => {
  const rows = [
    row('session_meta', { id: 'thread1', cwd: 'C:\\Projects\\OpenToken', git: { repository_url: 'git@github.com:owner/product.git', branch: 'feat/task' } }),
    context('turn1'),
    row('token_usage_record', { turn_id: 'turn1', response_id: 'r1', usage: usage(100, 60, 10) }),
    event('token_count', { info: { total_token_usage: usage(100, 60, 10), last_token_usage: usage(100, 60, 10) } }),
    row('token_usage_record', { turn_id: 'turn1', response_id: 'r2', usage: usage(60, 30, 8) }),
    event('token_count', { info: { total_token_usage: usage(160, 90, 18), last_token_usage: usage(60, 30, 8) } }),
    event('task_complete', { turn_id: 'turn1', last_agent_message: 'discard' }),
  ];
  const result = await parseCodex(rows);
  assert.deepEqual(result.map((item) => [item.type, item.input, item.repository, item.taskId]), [
    ['usage', 100, 'owner/product', taskKey('Codex', 'turn1')],
    ['usage', 60, 'owner/product', taskKey('Codex', 'turn1')],
    ['completed', undefined, 'owner/product', taskKey('Codex', 'turn1')],
  ]);
  assert.ok(!JSON.stringify(result).includes('discard'));
});

test('older cumulative Codex counters use deltas and skip repeated total rows', async () => {
  const result = await parseCodex([
    row('session_meta', { id: 'thread1' }), context('turn1'),
    event('token_count', { info: { total_token_usage: usage(100, 20, 30) } }),
    context('turn2'),
    event('token_count', { info: { total_token_usage: usage(100, 20, 30) } }),
    event('token_count', { info: { total_token_usage: usage(150, 40, 40), last_token_usage: usage(50, 20, 10) } }),
  ]);
  assert.deepEqual(result.map((item) => [item.input, item.output]), [[100, 30], [50, 10]]);
});

test('Codex keeps reset observations even when a counter carries no usage', async () => {
  const limits = [];
  const result = await parseCodex([
    row('session_meta', { id: 'thread1', creator_account_id: 'private-account-id' }),
    context('turn2', { effort: 'high' }),
    event('token_count', { rate_limits: { primary: {
      resets_at: 1796749200, window_minutes: 10080, used_percent: 41,
    }, secondary: null } }),
    row('token_usage_record', { turn_id: 'turn2', response_id: 'r2', usage: usage(100, 20, 10) }),
  ], '', limits);
  assert.equal(limits.length, 1);
  assert.equal(limits[0].end, 1796749200000);
  assert.equal(limits[0].used, 41);
  assert.equal(result[0].account, limits[0].account);
  assert.notEqual(limits[0].account, 'private-account-id');
  assert.equal(result[0].effort, 'high');
});

test('child usage rolls up under the parent turn without counting child completion', async () => {
  const [record] = await parseCodex([
    row('session_meta', { id: 'child', parent_thread_id: 'parent' }),
    context('turn3', { root_turn_id: 'turn-root' }),
    row('token_usage_record', { turn_id: 'turn3', response_id: 'child-r1', usage: usage(10, 0, 2) }),
    event('task_complete', { turn_id: 'turn3', root_turn_id: 'turn-root' }),
  ]);
  assert.equal(record.taskId, taskKey('Codex', 'turn-root'));
  assert.equal(record.isChild, true);
  assert.equal(record.input, 10);
});

test('token price is cache-aware and attribution is review-backed, with separate delivery output', () => {
  const taskId = taskKey('IDE', 'task1');
  const base = { at, taskId, branch: 'feature', model: 'known', repository: 'owner/product', source: 'IDE', engineer: 'alice' };
  const pr = { id: 'github:owner/product#1', type: 'pr', source: 'GitHub', repository: 'owner/product', headRepository: 'owner/product', branch: 'feature', engineer: 'alice', at, updatedAt: at, mergedAt: at };
  const push = { id: 'push:1', type: 'push', source: 'GitHub', repository: 'owner/product', engineer: 'alice', at };
  const data = {
    events: [
      { ...base, id: 'usage-1', type: 'usage', input: 8000, cached: 7000, output: 2000 },
      { ...base, id: 'usage-2', type: 'usage', taskId: '', model: 'unknown', input: 3000, cached: 0, output: 1000 },
      { ...base, id: 'complete', type: 'completed' },
    ],
    settings: { timezone: 'Africa/Johannesburg', repositories: [], rates: { known: [2, 0.2, 10] } },
    days: 7, now: +new Date(at), pullRequests: [pr], pushes: [push], reviews: {},
  };
  const tentative = summarize(data);
  assert.equal(tentative.tasks[0].suggestion?.id, pr.id);
  assert.equal(tentative.delivery[0].linkedUsage, undefined);
  const result = summarize({ ...data, reviews: { [taskId]: { category: 'useful', prId: pr.id } } });
  assert.equal(result.totals.tokens, 14000);
  assert.equal(result.totals.pricedTokens, 10000);
  assert.ok(Math.abs(result.totals.cost - 0.0234) < 1e-10);
  assert.ok(Math.abs(result.pricedPerMillion - 2.34) < 1e-10);
  assert.equal(result.bucket.unreviewed, 4000);
  assert.equal(result.bucket.useful, 10000);
  assert.equal(result.completed, 1);
  assert.equal(result.averageCompletedTokens, 10000);
  assert.equal(result.merged, 1);
  assert.equal(result.pushCount, 1);
  assert.equal(result.engineers[0].pushes, 1);
  assert.equal(result.delivery.find((item) => item.type === 'pr').linkedUsage.tokens, 10000);
});

test('GitHub collector maps push and pull request evidence independently', async () => {
  const result = await readGitHub('OWNER/App', 0, async (url) => url.endsWith('/pulls') ? [
    { number: 19, title: 'Fix imports', state: 'closed', created_at: at, updated_at: at, merged_at: at, user: { login: 'alice' }, head: { ref: 'fix', repo: { full_name: 'owner/app' } } },
  ] : [
    { id: 4, activity_type: 'push', actor: { login: 'alice' }, ref: 'refs/heads/fix', timestamp: at },
    { id: 5, activity_type: 'pr_merge', actor: { login: 'alice' }, ref: 'refs/heads/main', timestamp: at },
  ]);
  assert.equal(result.pullRequests[0].status, 'Merged');
  assert.equal(result.pushes.length, 1);
  assert.equal(result.pushes[0].branch, 'fix');
  assert.equal(result.errors.length, 0);
});

test('GitHub activity requests follow the server cursor', async () => {
  const requests = [];
  const result = await readGitHub('owner/app', 0, async (url, params) => {
    if (url.endsWith('/pulls')) return [];
    requests.push(params.after);
    const push = { id: params.after ? 2 : 1, ref: 'refs/heads/fix', timestamp: at, activity_type: 'push' };
    return { items: [push], next: params.after ? null : { after: 'activity-cursor' } };
  });
  assert.deepEqual(requests, [undefined, 'activity-cursor']);
  assert.equal(result.pushes.length, 2);
});

test('portable and OTLP imports are idempotent, and reviews persist through process restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-core-'));
  try {
    await writeFile(join(root, 'settings.json'), JSON.stringify({ codexRoot: join(root, 'empty'), timezone: 'UTC' }));
    const server = createService({ root, clock: () => +new Date(at) });
    const portable = [{ id: 'a', taskId: 'task1', source: 'Editor', type: 'usage', at, input: 20, cached: 5, output: 3, prompt: 'not retained' }];
    await server.ingest(portable);
    await server.ingest(portable);
    const otlp = { resourceSpans: [{ scopeSpans: [{ spans: [{ spanId: 'span1', traceId: 'trace', endTimeUnixNano: String(BigInt(+new Date(at)) * 1000000n), attributes: [
      { key: 'gen_ai.usage.input_tokens', value: { intValue: '15' } },
      { key: 'gen_ai.usage.output_tokens', value: { intValue: '2' } },
    ] }] }] }] };
    assert.equal(normalizeEvent(fromOtlp(otlp)[0]).input, 15);
    await server.ingest(otlp);
    const id = taskKey('Editor', 'task1');
    await server.review({ id, category: 'waste', title: 'New title' });
    const next = await createService({ root, clock: () => +new Date(at) }).dashboard();
    assert.equal(next.totals.tokens, 40);
    assert.equal(next.bucket.waste, 23);
    assert.equal(next.tasks.find((task) => task.id === id).title, 'New title');
    assert.ok(!JSON.stringify(next).includes('not retained'));
  } finally { await rm(root, { recursive: true, force: true }); }
});
