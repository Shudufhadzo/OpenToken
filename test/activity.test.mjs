import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import zlib from 'node:zlib';
import { accountReport, withLocalLimits } from '../src/account.mjs';
import { createCodexReader, parseCodex } from '../src/codex.mjs';
import { readAccountActivity, readGitHub } from '../src/github.mjs';
import { summarize } from '../src/metrics.mjs';
import { createService } from '../src/service.mjs';

const now = Date.parse('2026-12-25T10:30:00Z');
const at = new Date(now - 3600000).toISOString();
const settings = { timezone: 'Africa/Johannesburg', repositories: [], localEngineer: 'Jo' };
const report = options => summarize({ now, settings, events: [], reviews: {}, pullRequests: [], pushes: [], days: 1, ...options });
const row = (type, payload) => JSON.stringify({ type, payload, timestamp: at });
const message = (type, payload) => row('event_msg', { type, turn_id: 'test', ...payload });
const action = (type, id, payload) => message('item_completed', { item: { type, id, ...payload } });

test('Archiving keeps usage and completions, deduplicates overlapping files and stays inside an explicit root', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-archive-'));
  const originalHome = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = root;
    const sessions = join(root, 'sessions');
    const archive = join(root, 'archived_sessions');
    await Promise.all([mkdir(sessions), mkdir(archive)]);
    const content = [row('session_meta', { id: 's1' }), row('turn_context', { turn_id: 'test' }),
      row('token_usage_record', { response_id: 'r1', usage: { input_tokens: 50, output_tokens: 30 } }),
      message('task_complete', { duration_ms: 3000 })].join('\n');
    const path = join(sessions, 'one.jsonl');
    const service = createService({ root, clock: () => now });
    await writeFile(path, content);
    const initial = await service.dashboard();
    await writeFile(join(archive, 'one.jsonl.zst'), zlib.zstdCompressSync(content));
    const overlap = await service.dashboard();
    assert.match(overlap.sourcesStatus[0].detail, /2 session files · 1 compressed · 1 archived/);
    await rm(path);
    const moved = await service.dashboard();
    for (const data of [initial, overlap, moved]) {
      assert.equal(data.totals.tokens, 80);
      assert.equal(data.completed, 1);
    }
    await writeFile(join(root, 'settings.json'), JSON.stringify({ includeArchived: false }));
    assert.equal((await service.dashboard({ reuse: true })).totals.tokens, 0);
    await writeFile(join(root, 'settings.json'), JSON.stringify({ codexRoot: join(root, 'custom') }));
    assert.equal((await service.dashboard()).totals.tokens, 0);
  } finally {
    if (originalHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalHome;
    await rm(root, { recursive: true, force: true });
  }
});

test('Compressed Codex history survives rotation, deduplicates both copies, handles split lines and isolates broken archives', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-zstd-'));
  try {
    const path = join(root, 'rollout.jsonl');
    const content = [
      row('session_meta', { id: 'session' }), row('turn_context', { turn_id: 'test' }),
      row('response_item', { content: 'ignore'.repeat(90000) }),
      row('token_usage_record', { response_id: 'r', usage: { input_tokens: 42, output_tokens: 20 } }),
      message('token_count', { rate_limits: { primary: { used_percent: 28, resets_at: now / 1000 + 50, window_minutes: 300 } } }),
      action('CommandExecution', 'id', { aggregated_output: 'ignore'.repeat(90000), status: 'completed', exit_code: 0 }),
      message('task_complete', { duration_ms: 2000 }),
    ].join('\r\n');
    await writeFile(path, content);
    const read = createCodexReader(join(root, 'index'));
    const plain = await read(root, 0, 'Jo');
    assert.equal(plain.events.length, 3);
    await writeFile(path + '.zst', zlib.zstdCompressSync(content));
    const both = await read(root, 0, 'Jo');
    assert.equal(both.compressedFiles, 1);
    assert.equal(both.readFiles, 2);
    assert.equal(both.limits.length, 1);
    assert.deepEqual(both.events, plain.events);
    await rm(path);
    await writeFile(join(root, 'damaged.jsonl.zst'), Buffer.from('broken archive'));
    const archived = await createCodexReader()(root, 0, 'Jo');
    assert.equal(archived.skipped, 1);
    assert.equal(archived.readFiles, 1);
    assert.deepEqual(archived.events, plain.events);
    assert.doesNotMatch(JSON.stringify(archived), /ignore/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Reasoning share excludes unreported samples and includes explicit zeroes', async () => {
  const events = await parseCodex([
    row('token_usage_record', { response_id: 'measured', usage: { output_tokens: 20, reasoning_output_tokens: 10 } }),
    row('token_usage_record', { response_id: 'missing', usage: { output_tokens: 80 } }),
    row('token_usage_record', { response_id: 'zero', usage: { output_tokens: 5, reasoning_output_tokens: 0 } }),
  ]);
  const { activity, totals } = report({ events });
  assert.equal(totals.output, 105);
  assert.deepEqual([activity.reasoning, activity.sampledOutput], [10, 25]);
  assert.equal(report({ events: [events[1]] }).activity.sampledOutput, 0);
});

test('Codex timestamps, outcomes and output subsets retain counts without command, patch or conversation content', async () => {
  const records = await parseCodex([
    row('session_meta', { id: 'one', cwd: 'C:/Work/App' }),
    row('turn_context', { turn_id: 'test' }),
    row('token_usage_record', { response_id: 'R', usage: { input_tokens: 100, output_tokens: 20, reasoning_output_tokens: 9 } }),
    action('CommandExecution', 'c', { status: 'completed', exit_code: 0, command: 'private_command' }),
    action('CommandExecution', 'f', { status: 'failed', exit_code: 1, aggregated_output: 'private_output' }),
    action('FileChange', 'e', { status: 'completed', changes: { 'private_file': { content: 'private_body' }, second: {} } }),
    action('McpToolCall', 'm', { status: 'failed', arguments: 'private_args' }),
    action('ContextCompaction', 'k', {}),
    message('task_complete', { duration_ms: 35000, time_to_first_token_ms: 560, last_agent_message: 'private_reply' }),
    row('turn_context', { turn_id: 'stop' }),
    row('token_usage_record', { response_id: 'S', usage: { input_tokens: 40, output_tokens: 0 } }),
    message('turn_aborted', { turn_id: 'stop', reason: 'interrupted' }),
  ]);
  assert.ok(!JSON.stringify(records).includes('private_'));
  const data = report({ events: records });
  const a = data.activity;
  assert.equal(data.totals.tokens, 160);
  assert.equal(data.tasks.length, 2);
  const completed = data.tasks.find(task => task.completedAt);
  assert.deepEqual([completed.actions, completed.failedActions, completed.fileEdits], [4, 2, 2]);
  assert.equal(data.completed, 1);
  assert.deepEqual([a.finished, a.interrupted, a.stoppedTokens, a.reasoning, a.sampledOutput], [1, 1, 40, 9, 20]);
  assert.deepEqual([a.timed, a.medianMs, a.firstMs, a.commands, a.commandFailures, a.fileEdits, a.toolFailures, a.compactions], [1, 35000, 560, 2, 1, 2, 1, 1]);
  assert.deepEqual(a.hours[11], { hour: 11, tokens: 160, completed: 1 });
  assert.equal(report({ events: records, project: 'local:other' }).activity.commands, 0);
  assert.equal(report({ events: records, source: 'GitHub' }).activity.medianMs, null);
});

test('Today respects midnight, future readings, duplicate completions and zero latency', () => {
  const record = { taskId: 'turn', source: 'Codex', type: 'completed', at, durationMs: 100, firstMs: 0 };
  const { activity: a, totals } = report({ events: [record, record, { ...record, taskId: 'other', durationMs: 200 },
    { ...record, type: 'usage', input: 40, output: 0, at: '2026-12-24T21:59:59Z' },
    { ...record, type: 'usage', input: 50, output: 0, at: '2026-12-24T22:00:00Z', isChild: true },
    { ...record, type: 'usage', input: 180, output: 0, at: '2026-12-25T10:31:00Z' }] });
  assert.equal(a.finished, 2);
  assert.equal(a.medianMs, 150);
  assert.equal(a.runMs, 200);
  assert.equal(a.turnsPerHour, 36000);
  assert.equal(a.firstMs, 0);
  assert.equal(totals.tokens, 50);
  assert.equal(a.childTokens, 50);
  assert.equal(a.hours[0].tokens, 50);
});

test('Account summary is independent of local usage, prefers Codex and excludes identifiers, invalid and expired windows', () => {
  const window = { windowDurationMins: 300, usedPercent: 100, resetsAt: now / 1000 + 100 };
  const rates = { accountId: 'private', ordinaryUsageAllowed: false, rateLimits: { primary: { ...window, usedPercent: 28 } },
    rateLimitsByLimitId: { codex: { primary: window, secondary: { ...window, windowDurationMins: 10080, usedPercent: 0 } } },
    rateLimitResetCredits: { availableCount: 0 } };
  const usage = { summary: { lifetimeTokens: 30_000_000_000, peakDailyTokens: -10, currentStreakDays: 42 },
    dailyUsageBuckets: [{ startDate: '2026-12-23', tokens: 500 }, { startDate: 'secret', tokens: 5 }] };
  const a = accountReport(rates, usage, now);
  assert.equal(a.live, true);
  assert.equal(a.blocked, true);
  assert.equal(a.resets, 0);
  assert.equal(a.lifetime, 30_000_000_000);
  assert.equal(a.peak, null);
  assert.equal(a.streak, 42);
  assert.equal(a.daily.length, 1);
  assert.deepEqual(a.windows.map(w => w.used), [100, 0]);
  assert.doesNotMatch(JSON.stringify(a), /secret|private/);
  assert.equal(accountReport(rates, usage, now + 100_000).windows.length, 0);
  assert.equal(withLocalLimits(a, [], now + 100_000).live, false);
  assert.equal(accountReport({ rateLimits: { primary: { ...window, usedPercent: -1 } } }, null, now).live, false);
});

test('A failed push feed stays distinct from a measured zero even when the open PR queue succeeds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-push-status-'));
  try {
    const githubAccount = { login: 'Jo', id: 'ID' };
    await writeFile(join(root, 'settings.json'), JSON.stringify({ codexRoot: join(root, 'sessions'), githubAccount }));
    let offline = true;
    const service = createService({ root, clock: () => now, accountActivity: (account, cutoff) =>
      readAccountActivity(account, cutoff, async endpoint => {
        if (endpoint === 'graphql') return { items: { data: { viewer: { ...account,
          pullRequests: { nodes: [], pageInfo: { hasNextPage: false } }, backlog: { totalCount: 0, nodes: [] } } } } };
        if (offline) throw new Error('Push feed unavailable');
        return { items: [] };
      }) });
    const failed = await service.dashboard();
    assert.equal(failed.github.current, true);
    assert.equal(failed.githubPushUnavailable, true);
    assert.equal(failed.githubPushPartial, false);
    offline = false;
    const recovered = await service.dashboard({ refresh: true });
    assert.equal(recovered.githubPushUnavailable, false);
    assert.equal(recovered.pushCount, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Repository push failures respect the active project filter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-push-repos-'));
  try {
    await writeFile(join(root, 'settings.json'), JSON.stringify({ codexRoot: join(root, 'sessions'),
      repositories: ['team/failed', 'team/ready'] }));
    const service = createService({ root, clock: () => now, github: (repo, cutoff) =>
      readGitHub(repo, cutoff, async endpoint => {
        if (endpoint.endsWith('failed/activity')) throw new Error('Unavailable');
        return { items: [] };
      }) });
    const mixed = await service.dashboard();
    assert.equal(mixed.githubPushUnavailable, false);
    assert.equal(mixed.githubPushPartial, true);
    assert.equal((await service.dashboard({ project: 'repo:team/failed' })).githubPushUnavailable, true);
    const ready = await service.dashboard({ project: 'repo:team/ready' });
    assert.equal(ready.githubPushUnavailable, false);
    assert.equal(ready.githubPushPartial, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Reusing longer GitHub history marks only selections reaching the event cap as partial', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-coverage-'));
  try {
    await writeFile(join(root, 'settings.json'), JSON.stringify({ codexRoot: join(root, 'sessions'),
      githubAccount: { login: 'Jo', id: 'ID' }, timezone: 'UTC' }));
    let reads = 0;
    const service = createService({ root, clock: () => now, accountActivity: async () => {
      reads++;
      return { pullRequests: [], pushes: [], errors: [], pushCutoff: now - 10 * 86400000 };
    } });
    for (const days of [90, 30, 7, 1]) {
      const data = await service.dashboard({ days });
      assert.equal(data.githubPartial, false);
      assert.equal(data.githubPushPartial, days > 10);
    }
    assert.equal(reads, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Offline fallback never merges account windows, restores an expired limit or treats a missing sample as 100% free', () => {
  const latest = { meter: 'codex', minutes: 300, used: 84, end: now + 10_000, account: 'a', at: now - 100 };
  const older = { ...latest, account: 'b', minutes: 10080, used: 50, at: now - 500 };
  const offline = withLocalLimits(null, [older, latest], now);
  assert.deepEqual(offline.windows.map(w => w.used), [84]);
  assert.equal(offline.live, false);
  assert.equal(withLocalLimits(null, [older, latest], now + 10001).windows.length, 0);
  assert.equal(withLocalLimits(null, [], now).windows.length, 0);
  assert.equal(withLocalLimits(accountReport({ rateLimits: {} }, null, now), [latest], now).windows.length, 0);
});

test('GitHub keeps open work outside the period, highlights actual failures and separates code totals from pushes', async () => {
  const account = { id: 'ID', login: 'Jo' };
  const node = { number: 1, author: { login: 'Jo' }, repository: { nameWithOwner: 'team/app' }, updatedAt: at, createdAt: at,
    state: 'MERGED', mergedAt: at, additions: 180, deletions: 43, changedFiles: 4, commits: { totalCount: 3 } };
  const open = { ...node, number: 2, updatedAt: '2026-05-01T12:00:00Z', state: 'OPEN', mergedAt: null };
  const result = await readAccountActivity(account, now - 7 * 86400000, async endpoint => {
    if (endpoint !== 'graphql') return { items: [] };
    return { items: { data: { viewer: { ...account, pullRequests: { nodes: [node], pageInfo: { hasNextPage: false } },
      backlog: { totalCount: 3, nodes: [open, { ...open, number: 3, reviewDecision: 'CHANGES_REQUESTED' },
        { ...open, number: 4, statusCheckRollup: { state: 'FAILURE' } }] },
      contributionsCollection: { totalCommitContributions: 7 } } } } };
  });
  const { github, merged, pushCount } = report(result);
  assert.deepEqual([github.attention, github.open, merged, pushCount, github.checked], [2, 3, 1, 0, 0]);
  assert.equal(github.queue.at(-1).status, 'Open');
  assert.deepEqual([github.files, github.commits, github.additions, github.deletions], [4, 3, 180, 43]);
  assert.equal(github.contributions.commits, 7);
  assert.equal(report({ ...result, project: 'repo:other/team' }).github.open, 0);
  assert.equal(report({ ...result, engineer: 'Ada' }).github.contributions, undefined);
});
