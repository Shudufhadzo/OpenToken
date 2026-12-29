import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createService } from './service.mjs';

const [command, ...args] = process.argv.slice(2);
const service = createService();
try {
  if (command === 'link-github' || command === 'unlink-github') {
    const settings = await service.configure({ github: command === 'link-github' ? 'connect' : 'disconnect' });
    console.log(settings.githubLogin ? `Linked @${settings.githubLogin} to local activity.` : 'Disconnected GitHub.');
  } else if (command === 'import' && args[0]) {
    const data = JSON.parse((await readFile(args[0], 'utf8')).replace(/^\uFEFF/, ''));
    console.log(JSON.stringify(await service.ingest(data)));
  } else if (command === 'complete' && args[0]) {
    const settings = await service.readSettings();
    const [title, target, taskId = randomUUID(), source = 'IDE'] = args;
    const at = new Date().toISOString();
    console.log(JSON.stringify({ taskId, ...await service.ingest([{
      id: `complete:${taskId}`, taskId, at, type: 'completed', title, source, repository: target, engineer: settings.localEngineer,
    }]) }));
  } else if (command === 'summary') {
    const result = await service.dashboard({ days: Number(args[0]) });
    console.log(JSON.stringify({
      range: result.dates, tokens: result.totals.tokens, tokenUsage: result.tokenUsage,
      localTokens: result.totals.localTokens, pricedTokens: result.totals.pricedTokens,
      estimatedCost: result.totals.pricedTokens ? result.totals.cost : null, averagePricePerMillion: result.pricedPerMillion,
      completed: result.completed, merged: result.merged, pushes: result.githubPushUnavailable ? null : result.pushCount, sources: result.sourcesStatus,
      account: { live: result.account.live, blocked: result.account.blocked,
        windows: result.account.windows.map(w => ({ minutes: w.minutes, leftPercent: 100 - w.used,
          resetsAt: new Date(w.end).toISOString(), observedAt: new Date(w.at).toISOString() })),
        lifetimeTokens: result.account.lifetime, streak: result.account.streak },
      medianMs: result.activity.medianMs, turnsPerHour: result.activity.turnsPerHour, interrupted: result.activity.interrupted,
      openPRs: result.github.current ? result.github.open : null, githubPartial: result.githubPartial, pushPartial: result.githubPushPartial,
    }, null, 2));
  } else {
    console.log('Usage: npm run opentoken -- link-github | unlink-github | import <events.json> | complete <title> [owner/repo] [taskId] [source] | summary [1|7|30|90]');
    if (command && command !== '--help') process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
