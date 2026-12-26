const million = 1_000_000;
const minimumHighTurns = 5;
const resetClockTolerance = 90_000;
const ordered = (a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label);
const ratePerMillion = (cost, tokens) => tokens ? cost * million / tokens : null;

const usage = () => ({ tokens: 0, priced: 0, cost: 0, completed: new Set() });
const keyOf = (event) => event.model?.toLowerCase() || 'Unknown model';

const compactTokens = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 4 });

// Scale the bands to the typical task, so a single large task cannot flatten the chart.
export function taskSizeDistribution(sizes) {
  const count = sizes.length;
  if (!count) return { count, median: null, p90: null, max: null, bands: [] };
  sizes.sort((a, b) => a - b);
  const median = (sizes[Math.floor((count - 1) / 2)] + sizes[Math.floor(count / 2)]) / 2;
  const p90 = sizes[Math.ceil(count * 0.9) - 1];
  const target = Math.max(1, median / 2);
  const scale = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].map(n => Math.round(n * scale))
    .reduce((best, n) => Math.abs(n - target) < Math.abs(best - target) ? n : best);
  const bands = Array.from({ length: 5 }, (_, i) => {
    const from = compactTokens.format(i * step);
    const to = compactTokens.format((i + 1) * step);
    let label = i === 0 ? `≤${to}` : `>${from}–${to}`;
    if (step === 1) label = to;
    if (i === 4) label = `>${from}`;
    return { label, count: 0, tokens: 0 };
  });
  const total = sizes.reduce((sum, tokens) => sum + tokens, 0);
  for (const tokens of sizes) {
    const band = bands[Math.min(4, Math.ceil(tokens / step) - 1)];
    band.count++;
    band.tokens += tokens;
  }
  for (const band of bands) band.tokenShare = band.tokens / total;
  return { count, median, p90, max: sizes.at(-1), bands };
}

function tally(target, event, cost, completed) {
  const tokens = event.input + event.output;
  target.tokens += tokens;
  if (cost != null) {
    target.priced += tokens;
    target.cost += cost;
    if (completed) target.completed.add(event.taskId);
  }
}

export function efficiency(rows, rates, selectedEngineer) {
  const cohorts = new Map();
  const people = new Map();
  const highCompletedMix = new Map();
  for (const { event, cost, completed } of rows) {
    const model = keyOf(event);
    if (!cohorts.has(model)) cohorts.set(model, { all: usage(), high: usage(), highTurns: new Set() });
    const cohort = cohorts.get(model);
    const name = event.engineer || 'Unassigned';
    const selected = !selectedEngineer || name === selectedEngineer;
    if (selected) tally(cohort.all, event, cost, completed);
    if (event.taskId && String(event.effort).toLowerCase() === 'high' && cost != null) {
      tally(cohort.high, event, cost, completed);
      cohort.highTurns.add(event.taskId);
      if (completed) {
        if (!highCompletedMix.has(event.taskId)) highCompletedMix.set(event.taskId, new Map());
        const mix = highCompletedMix.get(event.taskId);
        mix.set(model, (mix.get(model) ?? 0) + event.input + event.output);
      }
    }
    if (!selected) continue;
    if (!people.has(name)) people.set(name, new Map());
    const work = people.get(name);
    if (!work.has(model)) work.set(model, usage());
    tally(work.get(model), event, cost, completed);
  }

  const baseline = new Map();
  const highOutput = new Map();
  for (const mix of highCompletedMix.values()) {
    const total = [...mix.values()].reduce((sum, tokens) => sum + tokens, 0);
    for (const [model, tokens] of mix) highOutput.set(model, (highOutput.get(model) ?? 0) + tokens / total);
  }
  const models = [...cohorts].map(([label, { all, high, highTurns }]) => {
    const highRate = highTurns.size >= minimumHighTurns ? ratePerMillion(high.cost, high.priced) : null;
    if (highRate > 0 && high.completed.size >= 3) baseline.set(label, { highRate, throughput: (highOutput.get(label) ?? 0) / high.priced });
    const tariff = rates[label];
    return { label, tokens: all.tokens, pricedTokens: all.priced, rate: ratePerMillion(all.cost, all.priced), highRate,
      highTurns: highTurns.size, tariff: Array.isArray(tariff) ? tariff : null };
  }).filter(model => model.tokens > 0).sort(ordered);

  const engineers = [...people].map(([label, work]) => {
    let tokens = 0, comparableTokens = 0, cost = 0, benchmark = 0, expected = 0;
    const completed = new Set();
    for (const [model, item] of work) {
      tokens += item.tokens;
      const reference = baseline.get(model);
      if (!reference || !item.priced) continue;
      comparableTokens += item.priced;
      cost += item.cost;
      benchmark += item.priced * reference.highRate / million;
      expected += item.priced * reference.throughput;
      for (const id of item.completed) completed.add(id);
    }
    const rate = ratePerMillion(cost, comparableTokens);
    const highRate = ratePerMillion(benchmark, comparableTokens);
    const status = profile(label, tokens, comparableTokens, cost, benchmark, completed.size, expected);
    return { label, tokens, comparableTokens, cost, benchmark, rate, highRate,
      completed: completed.size, expected: comparableTokens ? expected : null, profile: status };
  }).sort(ordered);
  return { models, engineers };
}

function profile(label, tokens, comparable, cost, benchmark, completed, expected) {
  if (label === 'Unassigned' || !tokens || comparable / tokens < .8) return 'Insufficient coverage';
  if (comparable < million || expected < 3) return 'Low volume';
  if (cost < benchmark * .9 && completed >= expected * .75) return 'Efficient';
  if (cost > benchmark * 1.1) return completed >= expected * .75 ? 'Power usage' : 'Potential waste';
  if (completed < expected * .75) return 'Low throughput';
  return 'Near baseline';
}

const meterLabel = (minutes) => minutes === 10_080 ? 'Weekly' : minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;

export function resetAnalytics(limits, events, firstDay, lastDay, dayKey, now, source) {
  if (source && source !== 'Codex') return [];
  const groups = new Map();
  for (const reading of limits) {
    if (reading.meter !== 'codex' || reading.at > now || reading.at > reading.end + resetClockTolerance) continue;
    const key = JSON.stringify([reading.account, reading.meter, reading.minutes]);
    if (!groups.has(key)) groups.set(key, { key, ...reading, observations: [] });
    groups.get(key).observations.push(reading);
  }
  const accounts = [...new Set([...groups.values()].map(({ account }) => account))].sort();
  const localEvents = events.filter(({ event }) => event.source === 'Codex');
  return [...groups.values()].map(group => {
    const { key, minutes, account, meter, observations } = group;
    const label = [meterLabel(minutes), meter !== 'codex' ? meter : '',
      accounts.length > 1 ? (account === 'local' ? 'Unidentified account' : `Account ${accounts.indexOf(account) + 1}`) : ''].filter(Boolean).join(' · ');
    const intervals = [];
    const duration = minutes * 60_000;
    for (const reading of observations.sort((a, b) => a.end - b.end || a.at - b.at)) {
      const last = intervals.at(-1);
      if (last && reading.end - last.scheduled <= resetClockTolerance) {
        last.firstSeen = Math.min(last.firstSeen, reading.at);
        if (reading.at >= last.lastSeen) {
          last.lastSeen = reading.at;
          last.used = reading.used;
        }
      } else {
        intervals.push({ start: Math.min(reading.end - duration, reading.at), scheduled: reading.end,
          used: reading.used, firstSeen: reading.at, lastSeen: reading.at });
      }
    }
    const windows = intervals.flatMap(({ start, scheduled, used, firstSeen, lastSeen }, index) => {
      const nextStart = intervals[index + 1]?.start ?? scheduled;
      const end = Math.min(scheduled, nextStart);
      if (end <= start || dayKey(start) > lastDay || dayKey(end - 1) < firstDay) return [];
      const status = end < scheduled ? 'Schedule changed' : end > now ? 'In progress'
        : (dayKey(start) < firstDay || firstSeen - start > 3_600_000) ? 'Partial window' : 'Observed window';
      return [{ start, end, scheduled, used, lastSeen, status, tokens: 0, completed: 0, projects: new Map(), done: new Set(),
        usedIsCurrent: end > now }];
    });
    let unallocatedTokens = 0;
    for (const { event, project, at } of localEvents) {
      if ((event.account ?? 'local') !== account) continue;
      // Observations are disjoint after schedule changes. Search by end time
      // and still check the start so a gap is never counted as a reset.
      let low = 0, high = windows.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (windows[mid].end <= at) low = mid + 1;
        else high = mid;
      }
      const found = windows[low]?.start <= at ? windows[low] : undefined;
      if (event.type === 'usage') {
        const tokens = event.input + event.output;
        if (!found) { unallocatedTokens += tokens; continue; }
        found.tokens += tokens;
        if (!found.projects.has(project.id)) found.projects.set(project.id, { label: project.label, tokens: 0 });
        found.projects.get(project.id).tokens += tokens;
      }
      if (event.type === 'completed' && found && event.taskId) found.done.add(event.taskId);
    }
    return { key, label, minutes, unallocatedTokens, windows: windows.map(({ projects, done, ...window }) => ({
      ...window, completed: done.size, projects: [...projects.values()].sort(ordered),
    })) };
  }).filter(group => group.windows.length).sort((a, b) => Number(b.windows.at(-1).usedIsCurrent) - Number(a.windows.at(-1).usedIsCurrent)
    || b.minutes - a.minutes || a.label.localeCompare(b.label));
}
