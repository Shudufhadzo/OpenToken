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
