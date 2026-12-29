import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { idFor } from './events.mjs';

const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const minute = 60_000;
// Used only to match today's sessions. Never serialize the account key.
const accountKeys = new WeakMap();

// Account figures belong to the signed-in Codex account. Never add these
// numbers to workstation events or apply project filters to a plan allowance.
export function accountReport(rates, usage, now = Date.now()) {
  const bucket = rates?.rateLimitsByLimitId?.codex ?? rates?.rateLimits;
  const windows = [];
  for (const window of [bucket?.primary, bucket?.secondary]) {
    if (!window) continue;
    const { usedPercent: used, windowDurationMins: minutes, resetsAt } = window;
    if (!(integer(minutes) > 0 && integer(resetsAt) && Number.isFinite(used) && used >= 0 && used <= 100)) continue;
    const end = resetsAt * 1000;
    if (end > now && end <= now + minutes * minute + 90_000) windows.push({ minutes, end, used, at: now });
  }
  const summary = usage?.summary;
  const buckets = new Map();
  for (const row of Array.isArray(usage?.dailyUsageBuckets) ? usage.dailyUsageBuckets : []) {
    const raw = row?.startDate;
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(raw)
        || !Number.isFinite(Date.parse(raw)) || integer(row.tokens) === null) continue;
    // Preserve the provider's calendar date even when a timestamp has an offset.
    const date = raw.slice(0, 10);
    if (new Date(date).toISOString().slice(0, 10) === date) buckets.set(date, row.tokens);
  }
  const daily = [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([date, tokens]) => ({ date, tokens }));
  const report = {
    windows, live: windows.length > 0, rateRead: !!rates, blocked: rates?.ordinaryUsageAllowed === false || bucket?.spendControlReached === true,
    resets: integer(rates?.rateLimitResetCredits?.availableCount),
    lifetime: integer(summary?.lifetimeTokens), peak: integer(summary?.peakDailyTokens),
    streak: integer(summary?.currentStreakDays), best: integer(summary?.longestStreakDays),
    longest: integer(summary?.longestRunningTurnSec), daily,
  };
  if (typeof rates?.accountId === 'string' && rates.accountId) accountKeys.set(report, idFor(rates.accountId));
  return report;
}

function localToday(events, account, today, timezone, now) {
  const key = accountKeys.get(account);
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const byAccount = new Map();
  for (const event of events) {
    if (event.type !== 'usage' || !event.session || event.source !== 'Codex' || (key && event.account !== key)) continue;
    const at = Date.parse(event.at);
    if (!(at <= now && at >= now - 2 * 86_400_000) || calendar.format(at) !== today) continue;
    byAccount.set(event.account, (byAccount.get(event.account) ?? 0) + event.input + event.output);
  }
  // Do not combine sessions from multiple logins when the CLI cannot identify one.
  return byAccount.size === 1 ? byAccount.values().next().value : null;
}

// Pair account totals with the same date range as the local report. Keep the
// original denominators for everything that requires attributed events.
export function withTokenUsage(summary, { account, accountScope, pending = false, events = [], now }) {
  const today = summary.dates.at(-1);
  const remote = new Map(account?.daily?.map(day => [day.date, day.tokens]));
  const estimate = accountScope && !pending && !remote.has(today)
    ? localToday(events, account, today, summary.timezone, now) : null;
  const daily = summary.daily.map(day => {
    const localTokens = day.tokens;
    if (!accountScope) return { ...day, localTokens, tokenSource: 'local' };
    const reported = remote.has(day.date);
    const tokens = reported ? remote.get(day.date) : day.date === today ? estimate : null;
    return { ...day, localTokens, tokens, tokenSource: reported ? 'account' : tokens === null ? 'unavailable' : 'local-today' };
  });
  const missingDays = daily.filter(day => day.tokens === null).length;
  const remoteDays = daily.filter(day => day.tokenSource === 'account').length;
  const tokens = missingDays === daily.length ? null : daily.reduce((sum, day) => sum + (day.tokens ?? 0), 0);
  let label = 'Local selection';
  if (accountScope) {
    label = pending ? 'Syncing Codex…' : tokens === null ? 'Codex unavailable'
      : estimate !== null ? (remoteDays ? 'Codex · Local today' : 'Local today') : 'Codex · All devices';
    if (missingDays && tokens !== null) label += ' · ' + (daily.length - missingDays) + '/' + daily.length + ' days';
  }
  const primary = values => ({ ...values, localTokens: values.tokens, tokens });
  return {
    ...summary, daily, totals: primary(summary.totals), dailySummary: primary(summary.dailySummary),
    tokenUsage: { scope: accountScope ? 'account' : 'local', label, remoteDays, localToday: estimate !== null, missingDays },
  };
}

export function withLocalLimits(account, readings, now) {
  const report = account ?? accountReport();
  if (report.rateRead || report.blocked) {
    const windows = report.windows.filter(w => w.end > now);
    return { ...report, windows, live: report.live && windows.length > 0 };
  }
  const observations = readings.filter(r => r.meter === 'codex' && r.at <= now && r.at < r.end)
    .sort((a, b) => b.at - a.at);
  const latest = observations[0];
  if (!latest) return report;
  const seen = new Set();
  const windows = [];
  for (const { account, minutes, at, end, used } of observations) {
    if (account !== latest.account || seen.has(minutes)) continue;
    seen.add(minutes);
    if (end > now && at === latest.at) windows.push({ minutes, end, used, at });
  }
  return { ...report, windows };
}

// Use the installed CLI's stdio protocol. No file-based credential access,
// account changes, model requests or long-running companion server.
function codexBinary() {
  if (process.platform !== 'win32') return 'codex';
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const pkg = join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'npm', 'node_modules', '@openai', 'codex');
  const platform = join(pkg, 'node_modules', '@openai', 'codex-win32-' + process.arch);
  const candidates = [platform, pkg].flatMap(root => ['bin', 'codex'].map(dir =>
    join(root, 'vendor', arch + '-pc-windows-msvc', dir, 'codex.exe')));
  for (const dir of (process.env.PATH || '').split(delimiter)) {
    if (isAbsolute(dir)) candidates.push(join(dir, 'codex.exe'));
  }
  return candidates.find(path => existsSync(path));
}

export async function readAccount({ binary = codexBinary(), timeout = 12_000 } = {}) {
  if (!binary) return null;
  return new Promise(resolve => {
    const child = spawn(binary, ['app-server', '--listen', 'stdio://'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], cwd: homedir(),
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const received = new Map();
    const timer = setTimeout(finish, timeout);
    let done = false;
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      if (child.exitCode === null) child.kill();
      resolve(accountReport(received.get(2), received.get(3)));
    }
    child.on('error', finish);
    child.stdout.on('error', finish);
    lines.on('error', finish);
    child.on('close', finish);
    child.stdin.on('error', finish);
    function send(method, id, params) {
      child.stdin.write(JSON.stringify({ method, id, params }) + '\n');
    }
    lines.on('line', line => {
      if (done) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.id === 1 && msg.result) {
        send('initialized');
        send('account/rateLimits/read', 2, { excludeResetCreditDetails: true });
        send('account/usage/read', 3, {});
      } else if (msg?.id === 2 || msg?.id === 3) {
        received.set(msg.id, msg.result);
        if (received.size === 2) finish();
      }
    });
    send('initialize', 1, { clientInfo: { name: 'OpenToken', version: '0.9.0' }, capabilities: { experimentalApi: true } });
  });
}
