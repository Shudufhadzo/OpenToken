import assert from 'node:assert/strict';
import test from 'node:test';
import { insightFixture } from './fixture.mjs';

test('reset analytics attribute usage once across a changed weekly boundary', () => {
  const now = Date.parse('2026-12-08T14:00:00Z');
  const report = insightFixture(now);
  const [group] = report.resets;
  assert.equal(group.label, 'Weekly');
  assert.equal(group.windows.length, 2);
  assert.equal(group.windows[0].end, group.windows[1].start);
  assert.equal(group.windows[0].status, 'Schedule changed');
  assert.equal(group.windows[0].tokens, 2_000_000);
  assert.equal(group.windows[1].tokens, 3_000_000);
  assert.equal(group.windows[1].used, 43);
  assert.equal(group.windows[1].completed, 9);
  assert.equal(group.windows[1].projects.reduce((sum, row) => sum + row.tokens, 0), group.windows[1].tokens);
  assert.equal(group.unallocatedTokens, 0);
});

test('efficiency profiles require coverage and use the model High-effort rate and throughput', () => {
  const report = insightFixture(Date.parse('2026-12-08T14:00:00Z'));
  const [model] = report.efficiency.models;
  assert.equal(model.highRate, 4);
  assert.equal(model.highTurns, 5);
  const people = Object.fromEntries(report.efficiency.engineers.map(person => [person.label, person]));
  assert.equal(people.Mira.profile, 'Efficient');
  assert.equal(people.Jay.profile, 'Power usage');
  assert.equal(people.Alex.profile, 'Potential waste');
  assert.equal(people['High sample'].profile, 'Near baseline');
  assert.equal(people.Alex.completed, 1);
  assert.equal(people.Jay.expected, 5);
});
import { summarize } from '../src/metrics.mjs';

const now = +new Date('2026-12-07T14:00:00.000Z');
const at = (hours) => new Date(now + hours * 3_600_000).toISOString();
const event = (taskId, options = {}) => ({
  taskId, at: at(-2), type: 'usage', source: 'IDE', engineer: 'ada', repository: 'owner/api',
  input: 100, cached: 35, output: 20, cost: 2, ...options,
});
const pr = (number, options = {}) => ({
  id: `github:owner/api#${number}`, number, title: `Work ${number}`, repository: 'owner/api', source: 'GitHub',
  engineer: 'ada', at: at(-96), updatedAt: at(-1), mergedAt: at(-1), ...options,
});
const analyze = (data) => summarize({
  now, days: 7, settings: { timezone: 'UTC', repositories: ['owner/api'] }, events: [], pullRequests: [], pushes: [], reviews: {}, ...data,
});

test('daily token mix reconciles with models and selection, including partial prices and local midnight', () => {
  const events = [
    event('first', { at: at(-17), model: 'A', cost: 0 }),
    event('next', { at: at(-16), model: 'A', cached: 55, cost: undefined }),
    event('next', { at: at(-15), model: 'B', input: 0, cached: 0, output: 500, cost: 1 }),
    event('next', { type: 'completed' }),
    event('other', { engineer: 'lee' }),
    event('other', { source: 'Other' }),
    event('other', { repository: 'owner/docs' }),
  ];
  for (const days of [7, 30, 90]) {
    const report = analyze({ days, events, engineer: 'ada', source: 'IDE', project: 'repo:owner/api',
      settings: { timezone: 'Africa/Johannesburg', repositories: [] } });
    assert.equal(report.daily.length, days);
    assert.equal(report.daily.at(-2).estimatedCost, 0);
    assert.equal(report.daily.at(-1).estimatedCost, 1);
    assert.deepEqual(report.daily.slice(-2).map(d => [d.input - d.cached, d.cached, d.output]), [[65, 35, 20], [45, 55, 520]]);
    assert.deepEqual(report.models.map(m => [m.label, m.tokens, m.pricedTokens]), [['B', 500, 500], ['A', 240, 120]]);
    for (const field of ['tokens', 'input', 'output', 'cached', 'pricedTokens']) {
      assert.equal(report.daily.reduce((sum, d) => sum + d[field], 0), report.totals[field]);
      assert.equal(report.dailySummary[field], report.totals[field]);
    }
    assert.equal(report.taskSizes.median, 620);
  }
});

test('task sizes use only observed usage through completion and keep missing usage distinct from zero', () => {
  const events = [
    event('split', { at: at(-240) }), event('split', { at: at(-24) }), event('split', { cost: undefined }),
    event('split', { type: 'completed' }), event('split', { type: 'completed' }), event('split', { at: at(-1) }),
    event('small', { input: 81 }), event('small', { type: 'completed' }),
    event('pending'), event('no-usage', { type: 'completed' }), event(''),
  ];
  const report = analyze({ events });
  assert.equal(report.completed, 3);
  assert.equal(report.taskSizes.count, 2);
  assert.equal(report.taskSizes.median, 170.5);
  assert.equal(report.taskSizes.p90, 240);
  assert.equal(report.taskSizes.max, 240);
  assert.equal(report.taskSizes.bands.reduce((sum, b) => sum + b.tokens, 0), report.dailySummary.taskTokens);
  const missing = analyze({ events: [event('alone', { type: 'completed' })] });
  assert.deepEqual(missing.taskSizes, { count: 0, median: null, p90: null, max: null, bands: [] });
});

test('task size bands include boundary values once and resist outliers, with a nearest-rank P90', () => {
  const sizes = [1_000_000, 100, 101, 150, 200, 200, 201, 300, 301, 400];
  const events = sizes.flatMap((input, i) => [
    event(String(i), { input, output: 0 }), event(String(i), { type: 'completed' }),
  ]);
  const { taskSizes } = analyze({ events });
  assert.equal(taskSizes.median, 200.5);
  assert.equal(taskSizes.p90, 400);
  assert.equal(taskSizes.max, 1_000_000);
  assert.equal(taskSizes.bands.at(-1).tokenShare, 1_000_000 / 1_001_953);
  assert.deepEqual(taskSizes.bands.map(b => [b.count, b.tokens]), [[1, 100], [4, 651], [2, 501], [2, 701], [1, 1_000_000]]);
});

test('a legacy cache delta cannot produce negative other input or inflate token counts', () => {
  const report = analyze({ events: [event('legacy', { input: 25, cached: 80, cost: undefined })] });
  assert.equal(report.totals.cached, 25);
  assert.equal(report.daily.at(-1).cached, 25);
  assert.equal(report.totals.tokens, 45);
  assert.equal(report.daily.at(-1).estimatedCost, null);
});

test('project rankings keep all tokens, leading projects and missing project attribution', () => {
  const result = analyze({
    events: [
      event('repo', { input: 1100, output: 100, cost: 4 }),
      event('repo', { type: 'completed' }),
      event('workspace', { source: 'Codex', title: 'Codex turn · Studio', repository: '', cost: undefined }),
      event('workspace', { type: 'completed', source: 'Codex', title: 'Codex turn · Studio', repository: '' }),
      event('unknown', { repository: '', input: 40, output: 5 }),
      event('linked', { repository: '', input: 40, output: 5 }),
    ],
    pullRequests: [pr(1)],
    reviews: { linked: { prId: 'github:owner/api#1' } },
  });
  assert.deepEqual(result.projects.map(({ label, tokens }) => [label, tokens]), [['owner/api', 1245], ['Studio', 120], ['Unassigned project', 45]]);
  assert.equal(result.projects.reduce((sum, project) => sum + project.tokens, 0), result.totals.tokens);
  assert.equal(result.projects[0].averageTaskCost, 4);
  assert.equal(result.projects[1].averageTaskCost, null);
  assert.equal(result.projects[1].completed, 1);
});

test('merge averages count fully priced PRs once and include recorded work before the report window', () => {
  const result = analyze({
    pullRequests: [pr(1), pr(2), pr(3, { engineer: 'lee' }), pr(4, { engineer: 'lee' }), pr(5)],
    events: [
      event('old', { at: at(-240), cost: 3 }),
      event('another', { cost: 5 }),
      event('after-merge', { at: at(0), cost: 77 }),
      event('partial', { cost: 9 }),
      event('partial', { cost: undefined }),
      event('unknown-rate', { cost: undefined }),
      event('priced-zero', { cost: 0 }),
    ],
    reviews: {
      old: { prId: 'github:owner/api#1' }, another: { prId: 'github:owner/api#1' }, 'after-merge': { prId: 'github:owner/api#1' },
      partial: { prId: 'github:owner/api#2' }, 'unknown-rate': { prId: 'github:owner/api#4' }, 'priced-zero': { prId: 'github:owner/api#5' },
    },
  });
  assert.equal(result.mergeCosts.merged, 5);
  assert.equal(result.mergeCosts.priced, 2);
  assert.equal(result.mergeCosts.average, 4);
  const rows = Object.fromEntries(result.mergeCosts.pullRequests.map((row) => [row.number, row]));
  assert.deepEqual([rows[1].tokens, rows[1].cost], [240, 8]);
  assert.deepEqual([rows[2].costStatus, rows[2].pricedTokens, rows[2].cost], ['partial', 120, 9]);
  assert.equal(rows[3].costStatus, 'unlinked');
  assert.equal(rows[4].costStatus, 'unpriced');
  assert.equal(rows[5].cost, 0);
  assert.deepEqual(result.mergeCosts.engineers.map(({ label, average }) => [label, average]), [['ada', 4], ['lee', null]]);
});

test('GitHub and AI source filters keep only evidenced delivery costs', () => {
  const data = {
    pullRequests: [pr(1), pr(2)],
    events: [event('task'), event('other', { source: 'Other' })],
    reviews: { task: { prId: 'github:owner/api#1' }, other: { prId: 'github:owner/api#2' } },
  };
  const filtered = analyze({ ...data, source: 'IDE' });
  assert.equal(filtered.mergeCosts.merged, 1);
  assert.equal(filtered.mergeCosts.pullRequests[0].number, 1);
  const github = analyze({ ...data, source: 'GitHub' });
  assert.equal(github.mergeCosts.priced, 2);
  assert.equal(github.totals.tokens, 0);
});

test('daily costs are weighted by finished work and distinguish unavailable values from zero', () => {
  const result = analyze({
    events: [
      event('t1', { at: at(-29), cost: 4 }), event('t1', { at: at(-28), type: 'completed' }),
      event('t1', { at: at(-27), cost: 99 }),
      event('t2', { at: at(-25), cost: 2 }), event('t2', { at: at(-5), type: 'completed' }),
      event('t3', { cost: 0 }), event('t3', { at: at(-1), type: 'completed' }),
      event('t4', { cost: undefined }), event('t4', { at: at(-1), type: 'completed' }),
    ],
    pullRequests: [pr(1), pr(2, { mergedAt: at(-28), updatedAt: at(-28) })],
    reviews: { t3: { prId: 'github:owner/api#1' } },
  });
  const yesterday = result.daily.at(-2);
  const today = result.daily.at(-1);
  assert.equal(yesterday.costPerTask, 4);
  assert.equal(today.costPerTask, 1);
  assert.equal(today.estimatedCost, 0);
  assert.equal(yesterday.estimatedCost, 105);
  assert.equal(result.daily[0].estimatedCost, null);
  assert.equal(today.pricedTasks, 2);
  assert.equal(today.costPerMerge, 0);
  assert.equal(yesterday.costPerMerge, null);
  assert.equal(result.daily.at(0).tokensPerTask, null);
  assert.equal(result.dailySummary.costPerTask, 2);
  assert.equal(result.dailySummary.tokensPerTask, 120);
  assert.equal(result.dailySummary.tokens, result.totals.tokens);
  assert.equal(result.dailySummary.costPerMerge, result.mergeCosts.average);
});

test('project filter applies to the aggregate and the daily chart without losing other project choices', () => {
  const input = {
    events: [
      event('a'), event('a', { at: at(-1), type: 'completed' }),
      event('b', { source: 'Codex', title: 'Codex turn · Lab', repository: '', input: 220, cost: 6 }),
      event('b', { at: at(-1), type: 'completed', source: 'Codex', title: 'Codex turn · Lab', repository: '' }),
    ],
    pullRequests: [pr(1)], reviews: { a: { prId: 'github:owner/api#1' } },
  };
  const repo = analyze({ ...input, project: 'repo:owner/api' });
  assert.equal(repo.dailySummary.tokens, 120);
  assert.equal(repo.dailySummary.costPerTask, 2);
  assert.equal(repo.daily.at(-1).costPerMerge, 2);
  const local = analyze({ ...input, project: 'local:lab' });
  assert.deepEqual(local.projectOptions.map((choice) => choice.id).sort(), ['local:lab', 'repo:owner/api']);
  assert.equal(local.daily.at(-1).tokens, 240);
  assert.equal(local.dailySummary.costPerTask, 6);
  assert.equal(local.dailySummary.merges, 0);
  assert.equal(local.dailySummary.costPerMerge, null);
});

import { signedInAccount, readAccountActivity } from '../src/github.mjs';
import { createService } from '../src/service.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const account = { login: 'Ada', id: 'node-1' };
test('account sync paginates authored PRs across projects, preserves fork evidence and filters other actors', async () => {
  assert.deepEqual(await signedInAccount(async () => ({ items: { login: 'Ada', node_id: 'node-1' } })), account);
  const node = { number: 8, updatedAt: at(-1), createdAt: at(-10), mergedAt: at(-1), author: { login: 'ada' },
    repository: { nameWithOwner: 'Team/API' }, headRepository: { nameWithOwner: 'Ada/Fork' }, headRefName: 'fix' };
  const push = { type: 'PushEvent', id: '44', created_at: at(-2), actor: { login: 'ada' },
    repo: { name: 'Team/Docs' }, payload: { ref: 'refs/heads/fix', head: 'a'.repeat(40) } };
  const result = await readAccountActivity(account, now - 7 * 86400000, async (endpoint, params) => {
    if (endpoint === 'graphql') {
      assert.match(params.query, /UPDATED_AT/);
      const nodes = params.cursor ? [node, { ...node, repository: { nameWithOwner: 'Team/Other' } },
        { ...node, number: 9, updatedAt: at(-240) }] : [node, { ...node, number: 10, author: { login: 'someone' } }];
      return { items: { data: { viewer: { ...account, pullRequests: { nodes, pageInfo: { hasNextPage: true, endCursor: 'next' } } } } } };
    }
    assert.equal(endpoint, 'users/Ada/events');
    if (params.page) return { items: [push, { ...push, id: '45', payload: { ref: 'refs/tags/v1' } }] };
    return { items: [push, { ...push, id: '66', actor: { login: 'lin' } }], next: { page: '2' } };
  });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.pullRequests.map(p => p.id), ['github:team/api#8', 'github:team/other#8']);
  assert.equal(result.pullRequests[0].headRepository, 'ada/fork');
  assert.equal(result.pullRequests[0].status, 'Merged');
  assert.equal(result.pushes.length, 1);
  assert.equal(result.pushes[0].branch, 'fix');
  const report = analyze({ ...result, engineer: 'Ada' });
  assert.equal(report.merged, 2);
  assert.equal(report.insights.medianMergeHours, 9);
  assert.deepEqual(report.projectOptions.map(p => p.label), ['owner/api', 'team/api', 'team/docs', 'team/other']);
  assert.equal(analyze({ ...result, project: 'repo:team/other' }).merged, 1);
});

test('account switches and partial push sync never substitute other authors or drop fetched PRs', async () => {
  await assert.rejects(signedInAccount(async () => { throw Error('secret'); }), /gh auth login/);
  const changed = await readAccountActivity(account, 0, async () => ({ items: { data: { viewer: { login: 'Ada', id: 'another' } } } }));
  assert.equal(changed.pullRequests.length, 0);
  assert.match(changed.errors[0], /sign-in changed/);
  const result = await readAccountActivity(account, 0, async (endpoint) => {
    if (endpoint !== 'graphql') throw Error('private error');
    const nodes = [{ number: 1, updatedAt: at(-1), author: { login: 'Ada' }, repository: { nameWithOwner: 'Ada/project' } }];
    return { items: { data: { viewer: { ...account, pullRequests: { nodes, pageInfo: { hasNextPage: false } } } } } };
  });
  assert.equal(result.pullRequests.length, 1);
  assert.deepEqual(result.errors, ['Push events unavailable.']);
});

test('linking is persistent, unifies local history, bypasses legacy repos and separates real collaborators', async () => {
  const root = await mkdtemp(join(tmpdir(), 'opentoken-account-'));
  try {
    await writeFile(join(root, 'settings.json'), JSON.stringify({ codexRoot: join(root, 'empty'), localEngineer: 'Local engineer',
      repositories: ['owner/api'], timezone: 'UTC' }));
    let calls = 0, repoCalls = 0, finish;
    const service = createService({ root, clock: () => now, identify: async () => account,
      github: async () => { repoCalls++; throw Error(); },
      accountActivity: async (who) => {
        assert.deepEqual(who, account);
        calls++;
        return new Promise(resolve => { finish = resolve; });
      } });
    await service.ingest([{ ...event('my', { engineer: 'Local engineer' }), id: '1' },
      { ...event('my', { engineer: 'Local engineer', type: 'completed' }), id: '2' },
      { ...event('other', { engineer: 'Sam' }), id: '3' }]);
    await service.configure({ github: 'connect' });
    const preview = await service.dashboard({ preview: true });
    assert.equal(preview.githubPending, true);
    assert.equal(preview.settings.localEngineer, 'Ada');
    assert.equal(preview.settings.githubLogin, 'Ada');
    assert.deepEqual(preview.settings.repositories, []);
    assert.equal((await createService({ root }).readSettings()).localEngineer, 'Ada');
    finish({ pullRequests: [pr(2, { engineer: 'Ada' })], pushes: [], errors: [] });
    const full = await service.dashboard({ reuse: true, engineer: 'Ada' });
    assert.equal(full.githubPending, false);
    assert.equal(full.engineers.length, 1);
    assert.equal(full.engineers[0].completed, 1);
    assert.equal(full.engineers[0].merged, 1);
    assert.equal(full.totals.tokens, 120);
    assert.deepEqual(full.engineerOptions, ['Ada', 'Sam']);
    assert.equal(full.insights.reviewId, full.tasks[0].id);
    await service.review({ id: full.insights.reviewId, category: 'useful', prId: 'github:owner/api#2' });
    assert.equal((await service.dashboard({ reuse: true })).insights.pending, 0);
    await service.configure({ github: 'disconnect' });
    const offline = await service.dashboard();
    assert.equal(offline.merged, 0);
    assert.equal(offline.completed, 1);
    assert.equal(offline.tasks.find(task => task.completedAt).linkedPrId, 'github:owner/api#2');
    assert.equal(offline.settings.githubLogin, '');
    assert.equal(calls, 1);
    assert.equal(repoCalls, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('work comparisons use matching complete local dates, weighted cost, true zeros and elapsed PR time', () => {
  const events = [-130, -60, -50, -49, -1].flatMap((h, i) => [
    event('task:' + i, { at: at(h), cost: [2, 0, 3, 6, 88][i] }),
    event('task:' + i, { at: at(h), type: 'completed' }),
  ]);
  const report = analyze({ events, pullRequests: [pr(1), pr(2, { at: at(-4) }), pr(3, { at: at(0) })] });
  assert.equal(report.insights.earlier.completed, 1);
  assert.equal(report.insights.recent.completed, 3);
  assert.equal(report.insights.recent.costPerTask, 3);
  assert.equal(report.insights.recent.end, '2026-12-06');
  assert.equal(report.insights.medianMergeHours, 49);
  assert.equal(report.insights.timedMerges, 2);
  assert.equal(report.completed, 5);
  assert.equal(analyze({ days: 30 }).insights.span, 7);
  assert.equal(analyze({ days: 90 }).insights.span, 28);
  assert.equal(analyze({}).insights.recent.costPerTask, null);
  assert.equal(analyze({}).insights.medianMergeHours, null);
});

test('engineer selection retains the same model baseline and filters delivery by PR author', () => {
  const events = Array.from({ length: 6 }, (_, i) => [
    event(String(i), { model: 'm', effort: i ? 'high' : 'medium', engineer: i ? 'jay' : 'ada' }),
    event(String(i), { type: 'completed', engineer: i ? 'jay' : 'ada' }),
  ]).flat();
  const report = analyze({ events, engineer: 'ada', pullRequests: [pr(1), pr(2, { engineer: 'jay' })] });
  assert.equal(report.efficiency.models[0].highTurns, 5);
  assert.equal(report.efficiency.engineers.length, 1);
  assert.equal(report.efficiency.engineers[0].comparableTokens, 120);
  assert.equal(report.completed, 1);
  assert.equal(report.merged, 1);
});
