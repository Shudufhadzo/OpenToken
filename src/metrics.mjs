import { reviewOptions } from './events.mjs';
import { activity, pullSignals } from './activity.mjs';
import { efficiency, resetAnalytics, taskSizeDistribution } from './insights.mjs';

export const standardRates = {
  'gpt-6.2-astra': [8, 0.4, 40, 10], 'gpt-6.2-sol': [2, 0.1, 10, 2.5],
  'gpt-6-astra': [10, 1, 50, 12.5], 'gpt-6.1-sol': [2, 0.1, 10, 2.5],
  'gpt-6.1-terra': [1, 0.05, 5, 1.25], 'gpt-6-luna': [0.1, 0.01, 0.5, 0.125],
  'gpt-5.6-sol': [5, 0.5, 30, 6.25], 'gpt-5.6-terra': [2, 0.2, 12, 2.5],
  'gpt-5.6-luna': [0.2, 0.02, 1.2, 0.25],
  'gpt-5.3-codex': [1.75, 0.175, 14],
};

const longContextModels = new Set(['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol',
  'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna']);

function estimate(event, rates, overrides) {
  if (event.cost != null) return event.cost;
  const model = event.model?.toLowerCase();
  const rate = rates[model];
  if (!Array.isArray(rate) || (event.cacheWrite && rate.length < 4)) return null;
  const cached = Math.min(event.cached ?? 0, event.input);
  const write = Math.min(event.cacheWrite ?? 0, event.input - cached);
  const inputCost = (event.input - cached - write) * rate[0] + cached * rate[1] + write * (rate[3] ?? 0);
  const outputCost = event.output * rate[2];
  const long = event.input > 272_000 && longContextModels.has(model) && !Object.hasOwn(overrides, model);
  return (long ? inputCost * 2 + outputCost * 1.5 : inputCost + outputCost) / 1e6;
}

const totals = () => ({ tokens: 0, input: 0, output: 0, cached: 0, cost: 0, pricedTokens: 0 });
const dayMilliseconds = 86_400_000;

function addUsage(target, event, cost) {
  const tokens = event.input + event.output;
  target.tokens += tokens;
  target.input += event.input;
  target.output += event.output;
  // Legacy counter deltas can reset separately. Cache reads are part of input.
  target.cached += Math.min(event.cached ?? 0, event.input);
  if (cost != null) {
    target.cost += cost;
    target.pricedTokens += tokens;
  }
}

function projectOf(event) {
  const repo = event.repository || '';
  const local = event.project || (event.source === 'Codex' && event.title?.startsWith('Codex turn · ') ? event.title.slice(13) : '');
  return {
    id: repo ? `repo:${repo}` : local ? `local:${local.toLowerCase()}` : 'unassigned',
    label: repo || local || 'Unassigned project',
    repository: repo,
    kind: repo ? 'repository' : local ? 'workspace' : 'unassigned',
  };
}

const dailyTotals = () => ({ ...totals(), completed: 0, tasksWithUsage: 0, taskTokens: 0, pricedTasks: 0, taskCost: 0, merges: 0, pricedMerges: 0, mergeCost: 0, pushes: 0 });
function dailyMetrics({ cost, ...day }) {
  return {
    ...day,
    estimatedCost: day.pricedTokens ? cost : null,
    tokensPerTask: day.tasksWithUsage ? day.taskTokens / day.tasksWithUsage : null,
    costPerTask: day.pricedTasks ? day.taskCost / day.pricedTasks : null,
    costPerMerge: day.pricedMerges ? day.mergeCost / day.pricedMerges : null,
  };
}

export function summarize({ events, limits = [], pullRequests, pushes, reviews, settings, days, now, repo, source, project: selectedProject,
  engineer: selectedEngineer, openPulls, openCount, contributions }) {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: settings.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dayKey = (when) => format.format(typeof when === 'number' ? when : Date.parse(when));
  const today = new Date(dayKey(now) + 'T00:00:00Z');
  const series = new Map(Array.from({ length: days }, (_, i) => {
    const date = new Date(+today - (days - i - 1) * 86_400_000).toISOString().slice(0, 10);
    return [date, { date, useful: 0, waste: 0, unreviewed: 0 }];
  }));
  const trend = new Map([...series.keys()].map((date) => [date, { date, ...dailyTotals() }]));
  const inRange = (date) => !!date && Date.parse(date) <= now && series.has(dayKey(date));
  const overrides = settings.rates ?? {};
  const rates = Object.assign(Object.create(null), standardRates, overrides);
  const total = totals();
  const bucket = { useful: 0, waste: 0, unreviewed: 0 };
  const byEngineer = new Map();
  const bySource = new Map();
  const byModel = new Map();
  const byProject = new Map();
  const projectOptions = new Map(settings.repositories.map((repository) => {
    const project = projectOf({ repository });
    return [project.id, project];
  }));
  const mergedUsage = new Map();
  const tasks = new Map();
  const allRepos = new Set(settings.repositories);
  const allSources = new Set();
  const engineerOptions = new Set();
  const person = item => item.engineer || 'Unassigned';
  const matchesPerson = item => !selectedEngineer || person(item) === selectedEngineer;
  const addRepository = name => {
    if (!name) return;
    allRepos.add(name);
    const p = projectOf({ repository: name });
    projectOptions.set(p.id, p);
  };
  const matchesRepository = (repository) => (!repo || repository === repo) && (!selectedProject || selectedProject === `repo:${repository}`);
  const matchesSource = (event) => !source || event.source === source;
  const matchesEvent = (event, project) => (!repo || project.repository === repo) && (!selectedProject || project.id === selectedProject) && matchesSource(event);
  const prsById = new Map(pullRequests.map((pr) => [pr.id, pr]));
  const roots = new Map();
  for (const event of events) {
    if (event.taskId && !event.isChild && (!roots.has(event.taskId) || event.type === 'completed')) roots.set(event.taskId, event);
  }
  const matchesByRef = new Map();
  for (const pr of pullRequests) {
    if (!pr.headRepository || !pr.branch || !pr.engineer) continue;
    const key = `${pr.headRepository}\n${pr.branch}\n${pr.engineer.toLowerCase()}`;
    const candidates = matchesByRef.get(key) ?? [];
    candidates.push(pr);
    matchesByRef.set(key, candidates);
  }

  const group = (map, label) => {
    if (!map.has(label)) map.set(label, { label, ...totals(), completed: 0, merged: 0, pushes: 0 });
    return map.get(label);
  };
  function projectGroup(project) {
    if (!byProject.has(project.id)) byProject.set(project.id, {
      ...project, ...totals(),
      completed: 0, pricedTasks: 0, pricedTaskCost: 0,
    });
    return byProject.get(project.id);
  }

  const linkedTaskCounts = new Map();
  for (const review of Object.values(reviews)) {
    if (review.prId) linkedTaskCounts.set(review.prId, (linkedTaskCounts.get(review.prId) ?? 0) + 1);
  }

  const knownProjects = new Map();
  function resolveEvent(raw) {
    const root = roots.get(raw.taskId);
    let event = raw.isChild && root ? { ...raw, repository: root.repository, branch: root.branch, title: root.title, engineer: root.engineer } : raw;
    const id = event.taskId || `unattributed:${event.source}`;
    const review = reviews[id] ?? {};
    const linkedPr = prsById.get(review.prId);
    const attributedRepository = root?.repository || linkedPr?.repository;
    if (!event.repository && attributedRepository) event = { ...event, repository: attributedRepository };
    const at = Date.parse(event.at);
    const date = at <= now && at >= now - (days + 1) * dayMilliseconds ? dayKey(at) : '';
    const key = event.repository || event.project || event.title || '';
    const projectKey = event.repository ? key : JSON.stringify([event.source, event.project, key]);
    if (!knownProjects.has(projectKey)) knownProjects.set(projectKey, projectOf(event));
    return { event, id, review, linkedPr, project: knownProjects.get(projectKey), at, date };
  }
  const resolvedEvents = events.map(resolveEvent);
  const completionDays = new Map();
  for (const { event, id, project, date } of resolvedEvents) {
    if (event.type === 'completed' && series.has(date) && matchesEvent(event, project)
      && event.at > (completionDays.get(id) ?? '')) completionDays.set(id, event.at);
  }
  const completionUsage = new Map();
  const selectedEvents = [];
  const activityEvents = [];
  const comparedUsage = [];

  // Prefer a human-confirmed PR. A branch/actor/time match is a suggestion only.
  for (const { event, id, review, linkedPr, project, at, date } of resolvedEvents) {
    if (event.repository) allRepos.add(event.repository);
    allSources.add(event.source);
    const selectedDate = series.has(date);
    if (!selectedDate && !linkedPr?.mergedAt) continue;
    const cost = event.type === 'usage' ? estimate(event, rates, overrides) : null;
    if (linkedPr?.mergedAt && matchesPerson(linkedPr) && event.type === 'usage' && (!source || source === 'GitHub' || event.source === source)
      && matchesRepository(linkedPr.repository) && inRange(linkedPr.mergedAt)
      && event.at <= linkedPr.mergedAt && at >= now - 91 * dayMilliseconds) {
      if (!mergedUsage.has(linkedPr.id)) mergedUsage.set(linkedPr.id, totals());
      addUsage(mergedUsage.get(linkedPr.id), event, cost);
    }
    if (!selectedDate || !matchesSource(event)) continue;
    projectOptions.set(project.id, project);
    if (!matchesEvent(event, project)) continue;
    engineerOptions.add(person(event));
    if (event.type === 'usage') {
      comparedUsage.push({ event, cost, completed: !!event.taskId && event.at <= (completionDays.get(id) ?? '') });
    }
    if (!matchesPerson(event)) continue;
    activityEvents.push(event);
    if (event.type === 'action') continue;
    if (event.source === 'Codex') selectedEvents.push({ event, project, at });
    const projectTotals = projectGroup(project);
    const category = reviewOptions.includes(review.category) && event.taskId ? review.category : 'unreviewed';
    if (!tasks.has(id)) tasks.set(id, {
      id, ...totals(), at: event.at, source: event.source, repository: event.repository, title: review.title || (event.taskId ? event.title || `${event.source} task` : `Unattributed ${event.source} usage`),
      engineer: event.engineer || 'Unassigned', branch: event.branch, projectId: projectTotals.id, category,
      status: event.taskId ? 'In progress' : 'Unattributed', completedAt: '', link: linkedPr, linkedPrId: review.prId || undefined,
    });
    const task = tasks.get(id);
    const engineer = group(byEngineer, event.engineer || 'Unassigned');
    const tool = group(bySource, event.source);
    if (event.type === 'interrupted' && !task.completedAt) task.status = 'Interrupted';
    if (event.type === 'completed') {
      if (!task.completedAt) {
        engineer.completed++;
        tool.completed++;
      }
      task.completedAt = completionDays.get(id);
      if (event.at === task.completedAt) {
        task.durationMs = event.durationMs;
        task.firstMs = event.firstMs;
      }
      task.status = 'Completed';
      if (!review.title && event.title) task.title = event.title;
    }
    if (event.at > task.at) task.at = event.at;
    if (event.type !== 'usage') continue;
    for (const target of [total, task, engineer, tool, group(byModel, event.model || 'Unknown model'), projectTotals]) addUsage(target, event, cost);
    const tokens = event.input + event.output;
    if (completionDays.has(id) && event.at <= completionDays.get(id)) {
      if (!completionUsage.has(id)) completionUsage.set(id, totals());
      addUsage(completionUsage.get(id), event, cost);
    }
    bucket[category] += tokens;
    series.get(date)[category] += tokens;
    addUsage(trend.get(date), event, cost);
  }

  for (const task of tasks.values()) {
    if (task.link || !task.branch) continue;
    const key = `${task.repository}\n${task.branch}\n${task.engineer.toLowerCase()}`;
    const candidates = (matchesByRef.get(key) ?? []).filter((pr) => pr.at && +new Date(pr.at) <= +new Date(task.at) + 7 * 86_400_000 && pr.updatedAt >= task.at);
    if (candidates.length === 1) task.suggestion = candidates[0];
  }
  const prUsage = new Map();
  for (const task of tasks.values()) {
    if (!task.link) continue;
    const aggregate = group(prUsage, task.link.id);
    aggregate.tokens += task.tokens;
    aggregate.cost += task.cost;
    aggregate.pricedTokens += task.pricedTokens;
    aggregate.completed++;
  }
  const delivery = [];
  const mergedPullRequests = [];
  const costByEngineer = new Map();
  const mergeTimes = [];
  if (settings.githubAccount || pullRequests.length || pushes.length || settings.repositories.length) allSources.add('GitHub');
  for (const pr of pullRequests) {
    const inSelection = (matchesRepository(pr.repository) && matchesSource(pr)) || mergedUsage.has(pr.id);
    const activityDate = [pr.mergedAt, pr.closedAt, pr.updatedAt, pr.at].find(inRange);
    if (!activityDate) continue;
    addRepository(pr.repository);
    if (!inSelection) continue;
    engineerOptions.add(person(pr));
    if (!matchesPerson(pr)) continue;
    const linkedUsage = prUsage.get(pr.id);
    delivery.push({ ...pr, linkedUsage, at: activityDate, openedInRange: inRange(pr.at) });
    if (!inRange(pr.mergedAt)) continue;
    const day = trend.get(dayKey(pr.mergedAt));
    day.merges++;
    const hours = (Date.parse(pr.mergedAt) - Date.parse(pr.at)) / 3_600_000;
    if (Number.isFinite(hours) && hours >= 0) mergeTimes.push(hours);
    const engineer = pr.engineer || 'Unassigned';
    group(byEngineer, engineer).merged++;
    const usage = mergedUsage.get(pr.id);
    const linkedTasks = linkedTaskCounts.get(pr.id) ?? 0;
    const costStatus = !linkedTasks ? 'unlinked' : !usage?.tokens ? 'no-usage' : !usage.pricedTokens ? 'unpriced'
      : usage.pricedTokens === usage.tokens ? 'priced' : 'partial';
    const dollars = usage?.pricedTokens ? usage.cost : null;
    mergedPullRequests.push({
      id: pr.id, number: pr.number, title: pr.title, repository: pr.repository, engineer, url: pr.url, mergedAt: pr.mergedAt,
      tokens: usage?.tokens ?? 0, pricedTokens: usage?.pricedTokens ?? 0, linkedTasks, costStatus, cost: dollars,
    });
    if (!costByEngineer.has(engineer)) costByEngineer.set(engineer, { label: engineer, merged: 0, priced: 0, cost: 0 });
    const tally = costByEngineer.get(engineer);
    tally.merged++;
    if (costStatus === 'priced') {
      tally.priced++;
      tally.cost += dollars;
      day.pricedMerges++;
      day.mergeCost += dollars;
    }
  }
  for (const push of pushes) {
    if (!inRange(push.at)) continue;
    addRepository(push.repository);
    if (!matchesRepository(push.repository) || !matchesSource(push)) continue;
    engineerOptions.add(person(push));
    if (!matchesPerson(push)) continue;
    delivery.push(push);
    group(byEngineer, push.engineer || 'Unassigned').pushes++;
    trend.get(dayKey(push.at)).pushes++;
  }
  const pricedPerMillion = total.pricedTokens ? total.cost * 1e6 / total.pricedTokens : null;
  const taskList = [...tasks.values()].sort((a, b) => b.at.localeCompare(a.at));
  const completed = taskList.filter((task) => task.completedAt);
  const taskSizes = [];
  for (const task of completed) {
    const totals = byProject.get(task.projectId);
    totals.completed++;
    const day = trend.get(dayKey(task.completedAt));
    day.completed++;
    const usage = completionUsage.get(task.id);
    if (usage?.tokens > 0) {
      taskSizes.push(usage.tokens);
      day.tasksWithUsage++;
      day.taskTokens += usage.tokens;
    }
    if (usage?.tokens > 0 && usage.pricedTokens === usage.tokens) {
      totals.pricedTasks++;
      totals.pricedTaskCost += usage.cost;
      day.pricedTasks++;
      day.taskCost += usage.cost;
    }
  }
  const pricedMerges = mergedPullRequests.filter((pr) => pr.costStatus === 'priced');
  const totalTrend = dailyTotals();
  for (const day of trend.values()) for (const field of Object.keys(totalTrend)) totalTrend[field] += day[field];
  const dates = [...series.keys()];
  const daily = [...trend.values()].map(dailyMetrics);
  const insights = productivity([...trend.values()], completed, mergeTimes);
  const comparison = efficiency(comparedUsage, rates, selectedEngineer);
  for (const pr of openPulls ?? []) addRepository(pr.repository);
  const queue = openPulls?.filter(pr => matchesRepository(pr.repository) && matchesPerson(pr) && matchesSource(pr));
  const github = pullSignals(delivery, new Set(mergedPullRequests.map(pr => pr.id)), queue);
  github.queuePartial = openCount > openPulls?.length;
  if (!selectedProject && !repo && (!selectedEngineer || selectedEngineer === settings.localEngineer) && (!source || source === 'GitHub')) {
    github.contributions = contributions;
    if (openCount != null) github.open = openCount;
  }
  return {
    totals: total, bucket, series: [...series.values()], pricedPerMillion, dates: [...series.keys()], timezone: settings.timezone,
    tasks: taskList, completed: completed.length,
    activity: activity(activityEvents, taskList, settings.timezone, now),
    github,
    taskSizes: taskSizeDistribution(taskSizes),
    averageCompletedTokens: dailyMetrics(totalTrend).tokensPerTask,
    daily, insights, engineerOptions: [...engineerOptions].sort(), dailySummary: dailyMetrics(totalTrend),
    merged: totalTrend.merges,
    pushCount: totalTrend.pushes,
    delivery: delivery.sort((a, b) => b.at.localeCompare(a.at)), pullRequests,
    engineers: [...byEngineer.values()].sort((a, b) => b.merged - a.merged || b.completed - a.completed || b.tokens - a.tokens),
    projects: [...byProject.values()].map(({ pricedTaskCost, ...project }) => ({
      ...project, averageTaskCost: project.pricedTasks ? pricedTaskCost / project.pricedTasks : null,
    })).sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label)),
    mergeCosts: {
      merged: mergedPullRequests.length, priced: pricedMerges.length,
      average: pricedMerges.length ? pricedMerges.reduce((sum, pr) => sum + pr.cost, 0) / pricedMerges.length : null,
      engineers: [...costByEngineer.values()].map(({ cost, priced, ...row }) => ({ ...row, priced, average: priced ? cost / priced : null }))
        .sort((a, b) => (b.average ?? -1) - (a.average ?? -1) || b.merged - a.merged),
      pullRequests: mergedPullRequests.sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || b.mergedAt.localeCompare(a.mergedAt)),
    },
    sources: [...bySource.values()].sort((a, b) => b.tokens - a.tokens),
    models: [...byModel.values()].sort((a, b) => b.tokens - a.tokens),
    repositories: [...allRepos].sort(), sourceOptions: [...allSources].sort(),
    projectOptions: [...projectOptions.values()].sort((a, b) => a.label.localeCompare(b.label)),
    resets: resetAnalytics(limits, selectedEvents, dates[0], dates.at(-1), dayKey, now, source),
    efficiency: comparison,
  };
}

// Compare adjacent equal spans inside the requested range. Exclude the current
// calendar day so that a half-finished day cannot depress the latest result.
function productivity(daily, completed, mergeTimes) {
  const span = daily.length === 90 ? 28 : daily.length === 30 ? 7 : 3;
  const period = rows => {
    const sum = dailyTotals();
    for (const row of rows) for (const key of Object.keys(sum)) sum[key] += row[key];
    return { start: rows[0]?.date, end: rows.at(-1)?.date, ...dailyMetrics(sum) };
  };
  const earlier = period(daily.slice(-2 * span - 1, -span - 1));
  const recent = period(daily.slice(-span - 1, -1));
  const activeDays = daily.filter(day => day.completed > 0).length;
  mergeTimes.sort((a, b) => a - b);
  const middle = Math.floor(mergeTimes.length / 2);
  const medianMergeHours = !mergeTimes.length ? null : (mergeTimes[middle] + mergeTimes[Math.floor((mergeTimes.length - 1) / 2)]) / 2;
  let reviewId = null, reviewTokens = 0, pending = 0;
  for (const task of completed) {
    if (task.category !== 'unreviewed' || !task.id.startsWith('task:') || !task.tokens) continue;
    pending++;
    if (task.tokens > reviewTokens) { reviewId = task.id; reviewTokens = task.tokens; }
  }
  return { activeDays, span, earlier, recent, medianMergeHours, timedMerges: mergeTimes.length, reviewId, reviewTokens, pending };
}
