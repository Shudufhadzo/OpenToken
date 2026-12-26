function median(values) {
  if (!values.length) return null;
  values.sort((a, b) => a - b);
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

// Input is already filtered by local calendar, source, project and engineer.
// Count terminal turns once. Command failures are signals, not a quality score.
export function activity(events, tasks, timezone, now) {
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: timezone });
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, tokens: 0, completed: 0 }));
  const info = { hours, currentHour: Number(clock.format(now)), commands: 0, commandFailures: 0,
    tools: 0, toolFailures: 0, fileEdits: 0, compactions: 0, childTokens: 0, reasoning: 0, sampledOutput: 0,
    interrupted: 0, stoppedTokens: 0, finished: 0 };
  const durations = [], first = [], intervals = [];
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const event of events) {
    if (event.type === 'usage') {
      const tokens = event.input + event.output;
      hours[Number(clock.format(Date.parse(event.at)))].tokens += tokens;
      if (event.isChild) info.childTokens += tokens;
      if (event.reasoning != null) {
        info.reasoning += event.reasoning;
        info.sampledOutput += event.output;
      }
    }
    if (event.type !== 'action') continue;
    const task = byId.get(event.taskId);
    if (task && event.kind !== 'ContextCompaction') {
      task.actions = (task.actions ?? 0) + 1;
      task.failedActions = (task.failedActions ?? 0) + (event.ok ? 0 : 1);
      task.fileEdits = (task.fileEdits ?? 0) + event.files;
    }
    if (event.kind === 'CommandExecution') {
      info.commands++;
      if (!event.ok) info.commandFailures++;
    } else if (event.kind === 'McpToolCall') {
      info.tools++;
      if (!event.ok) info.toolFailures++;
    } else if (event.kind === 'FileChange') info.fileEdits += event.files;
    else if (event.kind === 'ContextCompaction') info.compactions++;
  }
  for (const task of tasks) {
    if (task.completedAt) hours[Number(clock.format(Date.parse(task.completedAt)))].completed++;
    if (task.source !== 'Codex') continue;
    if (task.completedAt) {
      info.finished++;
      if (task.durationMs != null) durations.push(task.durationMs);
      if (task.durationMs > 0) {
        const end = Date.parse(task.completedAt);
        intervals.push([end - task.durationMs, end]);
      }
      if (task.firstMs != null) first.push(task.firstMs);
    } else if (task.status === 'Interrupted') {
      info.interrupted++;
      info.stoppedTokens += task.tokens;
    }
  }
  // Concurrent turns cover the same wall-clock time. Count that interval
  // once, using the full durations of turns finishing in the selection.
  let runMs = 0, until = -Infinity;
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    runMs += Math.max(0, end - Math.max(until, start));
    until = Math.max(until, end);
  }
  return { ...info, timed: durations.length, medianMs: median(durations), firstMs: median(first),
    runMs: runMs || null, turnsPerHour: runMs ? intervals.length * 3_600_000 / runMs : null };
}

export function pullSignals(delivery, mergedRequests, current) {
  const pulls = delivery.filter(item => item.type === 'pr');
  const merged = pulls.filter(item => mergedRequests.has(item.id));
  const open = current ?? pulls.filter(item => item.status === 'Open');
  const attention = pr => ['FAILURE', 'ERROR'].includes(pr.checks) || pr.review === 'CHANGES_REQUESTED';
  const sum = key => {
    const rows = merged.filter(item => Number.isSafeInteger(item[key]));
    return rows.length ? rows.reduce((total, item) => total + item[key], 0) : null;
  };
  const queue = open.sort((a, b) => Number(attention(b)) - Number(attention(a)) ||
    (b.updatedAt || b.at || '').localeCompare(a.updatedAt || a.at || ''))
    .map(pr => ({ id: pr.id, repository: pr.repository, number: pr.number, url: pr.url, title: pr.title, updatedAt: pr.updatedAt,
      status: ['FAILURE', 'ERROR'].includes(pr.checks) ? 'Checks failed' : pr.review === 'CHANGES_REQUESTED' ? 'Changes requested'
        : pr.draft ? 'Draft' : pr.review === 'REVIEW_REQUIRED' ? 'Review needed'
          : pr.checks === 'SUCCESS' ? 'Checks passed' : ['EXPECTED', 'PENDING'].includes(pr.checks) ? 'Pending' : 'Open' }));
  return { open: open.length, current: !!current, attention: open.filter(attention).length, queue,
    opened: pulls.filter(pr => pr.openedInRange).length, queueChecks: open.filter(pr => pr.checks).length,
    queuePassed: open.filter(pr => pr.checks === 'SUCCESS').length, drafts: open.filter(pr => pr.draft).length,
    needsReview: open.filter(pr => pr.review === 'REVIEW_REQUIRED').length,
    files: sum('files'), commits: sum('commits'), additions: sum('additions'), deletions: sum('deletions'),
    checked: pulls.filter(pr => pr.checks).length,
    passed: pulls.filter(pr => pr.checks === 'SUCCESS').length,
    detailed: merged.filter(pr => pr.files != null).length };
}
