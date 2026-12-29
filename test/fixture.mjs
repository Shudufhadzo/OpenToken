import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { taskKey } from '../src/events.mjs';
import { createService } from '../src/service.mjs';
import { summarize } from '../src/metrics.mjs';
import { withTokenUsage } from '../src/account.mjs';

export function insightFixture(now = Date.now()) {
  const day = 86_400_000;
  const first = now - 6 * day;
  const boundary = now - 2 * day;
  const deadline = first + 7 * day;
  const account = 'fixture-account';
  const limits = [
    [first + 10_000, deadline, 2], [boundary - 10_000, deadline, 92],
    [boundary + 10_000, boundary + 7 * day, 0], [now - 1_000, boundary + 7 * day, 43],
  ].map(([at, end, used]) => ({ account, meter: 'codex', minutes: 10_080, at, end, used }));
  const events = [];
  for (const [engineer, cost, effort, completions] of [
    ['High sample', 1, 'high', 5], ['Mira', .5, 'medium', 5], ['Jay', 2, 'xhigh', 5], ['Alex', 2, 'max', 1],
  ]) {
    for (let index = 0; index < 5; index++) {
      const time = index < 2 ? first + index * day + 60_000 : boundary + (index - 2) * day + 60_000;
      const at = new Date(Math.min(time, now - 2000)).toISOString();
      const taskId = `${engineer}:${index}`;
      const base = { account, taskId, at, engineer, effort, source: 'Codex', model: 'gpt-6.2-sol',
        repository: index % 2 ? 'lumen/payments' : 'lumen/platform' };
      events.push({ ...base, type: 'usage', input: 250_000, cached: 160_000, output: 0, cost });
      if (index < completions) events.push({ ...base, type: 'completed' });
    }
  }
  const settings = { timezone: 'UTC', repositories: [], localEngineer: 'Fixture' };
  const report = summarize({ now, days: 7, events, limits, reviews: {}, pullRequests: [], pushes: [], settings });
  return { ...withTokenUsage(report, { accountScope: false, now }), settings };
}

const titles = [
  ['Refactor billing event ingestion', 'lumen/payments', 'Codex', 'mira-chen', 1_112_000, 'useful', 148],
  ['Fix workspace invite redirects', 'lumen/platform', 'Cursor', 'jay-okafor', 594_000, 'useful', 83],
  ['Explore alternative cache strategy', 'lumen/platform', 'Codex', 'mira-chen', 475_000, 'waste', 0],
  ['Add retries to webhook delivery', 'lumen/payments', 'Claude Code', 'alex-rivera', 755_000, 'useful', 143],
  ['Trace intermittent queue latency', 'lumen/platform', 'Codex', 'jay-okafor', 491_000, 'unreviewed', 0],
  ['Document idempotency guarantees', 'lumen/payments', 'Cursor', 'alex-rivera', 583_000, 'useful', 139],
  ['Replace search indexing prototype', 'lumen/platform', 'Claude Code', 'mira-chen', 521_000, 'waste', 0],
  ['Add follow-up checks for imports', 'lumen/platform', 'Codex', 'jay-okafor', 928_000, 'useful', 79],
  ['Investigate token refresh failures', 'lumen/platform', 'Codex', 'alex-rivera', 670_000, 'unreviewed', 0],
  ['Test post-payment notifications', 'lumen/payments', 'Cursor', 'mira-chen', 780_000, 'useful', 133],
  ['Review retry edge cases', 'lumen/payments', 'Codex', 'alex-rivera', 508_000, 'unreviewed', 0],
  ['Test checkout reconciliation', 'lumen/payments', 'Claude Code', 'jay-okafor', 505_000, 'useful', 130],
];

export async function seedFixture(root, now = Date.now()) {
  const events = [], pullRequests = [], pushes = [], reviews = {};
  const date = (day) => new Date(now - day * 86_400_000).toISOString();
  titles.forEach(([title, repository, source, engineer, tokens, category, number], i) => {
    const at = date(Math.floor([0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 6, 6][i]));
    const taskId = taskKey(source, String(i));
    const base = { at, source, engineer, title, repository, taskId: String(i), branch: `task-${i}` };
    const output = Math.round(tokens * 0.12), cached = Math.round(tokens * (0.44 + (i % 3) * 0.06));
    events.push({ ...base, id: `fixture:usage:${i}`, type: 'usage', model: ['gpt-6.2-sol', 'Cursor model', 'Claude Sonnet'][i % 3], input: tokens - output, cached, output, cost: i === 7 ? undefined : tokens / 1e6 * (4.4 + i * 0.16) });
    if (i !== 4 && i !== 8) events.push({ ...base, id: `fixture:completed:${i}`, type: 'completed',
      durationMs: (i + 2) * 34000, firstMs: (i + 2) * 640 });
    reviews[taskId] = { category };
    if (!number) return;
    const pr = { ...base, id: `github:${repository}#${number}`, number, source: 'GitHub', type: 'pr', status: 'Merged', updatedAt: at, closedAt: at, mergedAt: at, headRepository: repository, url: `https://github.com/${repository}/pull/${number}` };
    pullRequests.push({ ...pr, files: i + 2, additions: 100 + i * 12, deletions: 40, checks: 'SUCCESS', commits: i + 1 });
    pushes.push({ ...base, id: `push:fixture:${i}`, source: 'GitHub', title: `Push to ${base.branch}`, type: 'push' });
    if (i !== 9) reviews[taskId].prId = pr.id;
  });
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'settings.json'), JSON.stringify({
    repositories: ['lumen/payments', 'lumen/platform'], localEngineer: 'local-tester', timezone: 'UTC', codexRoot: join(root, 'empty'),
  }));
  const service = createService({
    root, clock: () => now,
    github: async (repository) => ({
      pullRequests: pullRequests.filter((pr) => pr.repository === repository),
      pushes: pushes.filter((push) => push.repository === repository), errors: [],
    }),
  });
  await service.ingest(events);
  await Promise.all(Object.entries(reviews).map(([id, review]) => service.review({ id, ...review })));
  // Only the isolated UI fixture gets a stand-in account. The real collector
  // used in the restart checks still reads the empty session folder.
  return { ...service, async dashboard(options) {
    const sample = await service.dashboard(options);
    const at = Date.now();
    sample.account = { ...sample.account, live: true, streak: 18, best: 42, lifetime: 578300000, peak: 9100000,
      windows: [{ minutes: 10080, at, end: at + 136000000, used: 38 }],
      daily: Array.from({ length: 145 }, (_, i) => ({ date: new Date(now - (144 - i) * 86400000).toISOString().slice(0, 10),
        tokens: i % 7 === 3 ? 0 : Math.floor(Math.abs(Math.sin(i * 3.73)) * 8950000) })) };
    const { project, repo, engineer, source } = options ?? {};
    return withTokenUsage(sample, { account: sample.account, now,
      accountScope: !project && !repo && !engineer && (!source || source === 'Codex') });
  } };
}
