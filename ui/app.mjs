
const $ = (selector, root = document) => root.querySelector(selector);
const pageInfo = {
  overview: ['Overview', 'Productivity', 'Editor tasks, GitHub delivery and estimated costs.'],
  usage: ['Usage', 'Token usage', 'Explore daily usage, completed task sizes and estimated costs by model.'],
  tasks: ['Tasks', 'Tasks and GitHub activity', 'Review tasks and link them to pull requests.'],
  engineers: ['Engineers', 'Work by engineer', 'Compare completed tasks, merged pull requests, and token use.'],
  sources: ['Sources', 'Data sources', 'Connect GitHub and manage how local activity is recorded.'],
};
const categories = { useful: 'Useful', waste: 'Marked waste', unreviewed: 'Unreviewed' };
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
const regular = new Intl.NumberFormat('en');
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dateDisplay = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const dash = '—';
let page = 'overview', days = 7, project = '', engineer = '', source = '', metric = 'work', data, activeTask, sequence = 0;

const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (key) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[key]);
const n = (value) => value == null ? dash : compact.format(value);
const pushes = (count) => data.githubPending || data.githubPushUnavailable ? dash : n(count);
const money = (value) => value == null ? dash : usd.format(value);
const linked = () => !!(data.settings.githubLogin || data.settings.repositories.length || data.delivery.length);
const pct = (value) => `${Math.round(value * 100)}%`;
const date = (value) => dateDisplay.format(new Date(value));
const validLink = (url) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|commit\/[a-f\d]{40})$/i.test(url ?? '');
const option = (value, label, selected) => `<option value="${safe(value)}"${value === selected ? ' selected' : ''}>${safe(label)}</option>`;
const dot = (category) => `<i class="dot ${category}" aria-hidden="true"></i>`;
const empty = (message) => `<p class="empty">${safe(message)}</p>`;

let taskLimit = 40;
let app;
let vscode;
let connected;
const replies = new Map();
if (typeof acquireVsCodeApi === 'function') {
  vscode = acquireVsCodeApi();
  window.addEventListener('message', ({ data }) => {
    if (data?.event === 'refresh') void load();
    if (!replies.has(data?.request)) return;
    const pending = replies.get(data.request);
    clearTimeout(pending.timer);
    replies.delete(data.request);
    if (data.error) pending.reject(new Error(data.error));
    else pending.resolve(data.result);
  });
} else if (__MCP__ && window.parent !== window) {
  // esbuild eliminates this dependency entirely in the VS Code webview.
  const { App } = require('@modelcontextprotocol/ext-apps');
  app = new App({ name: 'OpenToken', version: '0.9.0' });
  connected = app.connect();
}

async function call(action, input) {
  if (vscode) return new Promise((resolve, reject) => {
    const request = globalThis.crypto.randomUUID();
    const timer = setTimeout(() => { replies.delete(request); reject(new Error('OpenToken timed out. Try Refresh.')); }, 240_000);
    replies.set(request, { resolve, reject, timer });
    vscode.postMessage({ action, request, input });
  });
  if (app) {
    await connected;
    const result = await app.callServerTool({ name: `opentoken_${action}`, arguments: input }, { timeout: 240_000 });
    if (result.isError) throw new Error(result.content?.[0]?.text || 'OpenToken request failed.');
    return result.structuredContent;
  }
  const response = await fetch(`/api/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function table(label, headings, html, compactRows = false) {
  return `<div class="table-wrap" tabindex="0" role="region" aria-label="${safe(label)}">
    <table${compactRows ? ' class="compact-rows" role="table"' : ''}><thead><tr>${headings.map((heading, i) => `<th scope="col"${i > 0 && heading[1] ? ' class="table-num"' : ''}>${safe(heading[0])}</th>`).join('')}</tr></thead><tbody>${html}</tbody></table>
  </div>`;
}
function duration(ms) {
  if (ms == null) return dash;
  return ms < 1000 ? ms + 'ms' : ms < 60000 ? +(ms / 1000).toFixed(1) + 's'
    : ms < 3600000 ? Math.floor(ms / 60000) + 'm ' + Math.floor(ms / 1000 % 60) + 's'
      : +(ms / 3600000).toFixed(1) + 'h';
}

function timeLeft(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  return minutes >= 1440 ? Math.floor(minutes / 1440) + 'd ' + Math.floor(minutes / 60 % 24) + 'h'
    : minutes >= 60 ? Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm' : minutes ? minutes + 'm' : '<1m';
}

function capacity() {
  const a = data.account;
  const now = Date.now();
  const windows = a.windows.filter(w => w.end > now).sort((x, y) => y.used - x.used);
  const main = windows[0];
  const name = w => w.minutes === 10080 ? 'Weekly' : w.minutes % 60 ? w.minutes + 'm' : w.minutes / 60 + 'h';
  const age = main ? now - main.at : null;
  const status = a.blocked ? 'Blocked' : data.accountPending ? 'Syncing' : !main ? 'No reading'
    : a.live && age < 180000 ? 'Live' : safe(timeLeft(age)) + ' ago';
  const left = main ? 100 - main.used : null;
  const remaining = main && Math.min(1, (main.end - now) / (main.minutes * 60000));
  const second = windows[1];
  const dateTime = end => new Date(end).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return `<section class="panel allowance"><div class="mini-line"><h2>Codex limits</h2><small>${status}</small></div>
    ${main ? `<div class="read-limit"><div><span>${name(main)} reset</span><strong>${safe(timeLeft(main.end - now))}</strong>
      <small>${dateTime(main.end)}</small></div>
      <div class="gauge" style="--level:${left * 2.7}deg;--tint:${a.blocked || left <= 10 ? 'var(--orange)' : left <= 25 ? '#ffcc70' : 'var(--green)'}">
        <b>${n(left)}%</b><small>left</small></div></div>
      <div class="mini-line"><span>${second ? name(second) + ' left' : 'Time left'}</span><b>${second ? n(100 - second.used) + '% · ' + safe(timeLeft(second.end - now)) : pct(remaining)}</b></div>
      ${meter(second ? 1 - second.used / 100 : remaining)}` : '<p class="empty">Refresh after using Codex</p>'}
    ${a.lifetime != null ? `<div class="mini-line scope"><span>Lifetime ${n(a.lifetime)}</span><span>${a.streak == null ? '' : n(a.streak) + 'd streak'}</span></div>` : ''}
    </section>`;
}

function tokenTrace() {
  const { totals, daily, activity, tokenUsage } = data;
  if (totals.tokens == null) return empty(data.accountPending ? 'Checking Codex…' : 'No Codex total reported for this period.');
  const hourly = daily.length === 1;
  // Account buckets are daily. Even today's fallback excludes some local events.
  if (hourly && tokenUsage.scope === 'account') return empty(tokenUsage.localToday
    ? 'Today’s estimate will update when Codex reports usage.' : 'Codex reports a daily total across devices.');
  const samples = hourly ? activity.hours : daily;
  const rows = hourly ? samples.slice(0, activity.currentHour + 1) : samples;
  const peak = Math.max(...rows.map(row => row.tokens ?? 0), 1);
  const position = i => i / (samples.length - 1);
  // Break the line at unreported dates. A reported zero still touches the baseline.
  const segments = [];
  const targets = rows.map((row, i) => {
    const when = hourly ? row.hour + ':00' : date(row.date);
    const source = row.tokenSource === 'account' ? 'Codex' : 'Local';
    const value = row.tokens == null ? 'Unavailable' : `${regular.format(row.tokens)} tokens · ${source}`;
    if (row.tokens != null) {
      if (rows[i - 1]?.tokens == null) segments.push([]);
      segments.at(-1).push({ x: position(i) * 600, y: 104 - row.tokens / peak * 98 });
    }
    return `<i class="${row.tokens == null ? 'gap' : ''}" style="left:${position(i) * 100}%" title="${when} · ${value}"></i>`;
  }).join('');
  const paths = segments.map(segment => {
    const first = segment[0];
    if (segment.length === 1) return `<circle cx="${first.x}" cy="${first.y}" r="3" fill="var(--green)"/>`;
    const points = segment.map(p => p.x + ',' + p.y).join(' ');
    return `<polygon points="${first.x},105 ${points} ${segment.at(-1).x},105" fill="url(#wave)"/>
      <polyline points="${points}" fill="none" stroke="var(--green)" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }).join('');
  const labels = hourly ? ['00h', '06h', '12h', '18h', '23h'] : Array.from({ length: 7 }, (_, i) => {
    const d = rows[Math.round(i * (rows.length - 1) / 6)].date;
    return rows.length === 7 ? d.slice(-2) : date(d);
  });
  return `<div class="trace"><svg aria-hidden="true" viewBox="0 0 600 106" preserveAspectRatio="none">
        <defs><linearGradient id="wave" x2="0" y2="1"><stop stop-color="#52e9ba" stop-opacity=".42"/><stop offset="1" stop-color="#52e9ba" stop-opacity="0"/></linearGradient></defs>
        ${paths}</svg>${targets}</div>
      <div class="mini-line ticks">${labels.map(text => '<small>' + text + '</small>').join('')}</div>`;
}

function usageSummary() {
  const { totals, daily, tokenUsage } = data;
  const period = daily.length === 1 ? 'Today' : date(daily[0].date) + ' – ' + date(daily.at(-1).date);
  return `<section class="panel token-line"><div class="mini-line"><h2>Tokens used</h2><small>${period}</small></div>
    <strong title="${totals.tokens == null ? 'Unavailable' : regular.format(totals.tokens)}">${n(totals.tokens)}</strong>
    <div class="mini-line token-source"><b>${safe(tokenUsage.label)}</b></div>
    ${tokenTrace()}</section>`;
}

function stats() {
  const { activity: a, taskSizes, completed, insights, github: g } = data;
  const items = [
    ['Tasks done', n(completed), a.turnsPerHour ? `${+a.turnsPerHour.toFixed(1)} turns / run hour` : `${insights.activeDays} active days`],
    a.medianMs == null ? ['Local output', n(data.totals.output), n(data.totals.input) + ' input']
      : ['Median turn', duration(a.medianMs), a.firstMs == null ? 'Timed Codex turns' : duration(a.firstMs) + ' first token'],
    ['Tokens / task', n(taskSizes.median), 'Local · ' + n(taskSizes.p90) + ' at P90'],
    linked() && (!source || source === 'GitHub') ? [g.current ? 'Open PRs' : 'Merged PRs', data.githubPending || data.githubPartial && !g.current ? dash : n(g.current ? g.open : data.merged),
      data.githubPending ? 'Syncing' : (g.current ? n(data.merged) + ' merged · ' : '') + pushes(data.pushCount) + (data.githubPushPartial ? '+ pushes' : ' pushes')]
      : ['File edits', n(a.fileEdits), n(a.interrupted) + ' interrupted'],
  ];
  return `<div class="stats">${items.map(([title, value, hint]) =>
    `<article class="stat"><span class="stat-label">${title}</span><strong>${value}</strong><small>${hint}</small></article>`).join('')}</div>`;
}

function signals() {
  const { activity: a, github: g } = data;
  const bar = (title, success, total) => total ? `<div class="mini-line"><span>${title}</span><b>${n(success)} / ${n(total)} · ${pct(success / total)}</b></div>${meter(success / total)}` : '';
  const codex = `<section class="panel signal"><h2>Local Codex activity</h2>
    <div class="mini-line"><span>${n(a.fileEdits)} file edits</span><span>${n(a.interrupted)} interrupted</span><span>${duration(a.runMs)} run</span></div>
    ${bar('Finished', a.finished, a.finished + a.interrupted)}${bar('Commands passed', a.commands - a.commandFailures, a.commands)}
    ${bar('Tool calls passed', a.tools - a.toolFailures, a.tools)}${bar('Reasoning / output', a.reasoning, a.sampledOutput)}</section>`;
  if (!linked() || source && source !== 'GitHub') return codex;
  const c = g.contributions;
  const list = g.queue.map(item => validLink(item.url) ? `<a href="${safe(item.url)}" target="_blank" rel="noreferrer" title="${safe(item.title)}"><span>${safe(item.repository)} #${item.number}</span><b>${safe(item.status)} ↗</b></a>` : '').join('');
  return `<div class="overview-grid lower">${codex}<section class="panel signal"><div class="mini-line"><h2>GitHub</h2><span>${g.attention ? n(g.attention) + ' flagged' : ''}</span></div>
    ${g.detailed ? `<div class="mini-line"><span>${n(g.files)} files</span><b>+${n(g.additions)} / −${n(g.deletions)}</b><span>${n(g.commits)} PR commits</span></div>` : ''}
    ${c ? `<div class="mini-line"><span>30 days</span><span>${n(c.commits)} commits</span><span>${n(c.reviews)} reviews</span></div>` : ''}
    ${list ? `<div class="queue">${list}</div>` : '<small>' + (data.githubPending ? 'Syncing…' : data.githubPartial ? 'Partial results' : 'No open PRs in view') + '</small>'}</section></div>`;
}

function activity() {
  const stride = days <= 7 ? 1 : days === 30 ? 5 : 10;
  const groups = [];
  for (let i = 0; i < data.daily.length; i += stride) {
    const rows = data.daily.slice(i, i + stride);
    const sum = key => rows.reduce((total, day) => total + day[key], 0);
    const start = rows[0].date;
    const last = rows.at(-1).date;
    groups.push({
      label: stride === 1 ? dayName.format(new Date(start)) : date(start),
      title: stride === 1 ? date(start) : `${date(start)} – ${date(last)}`,
      completed: sum('completed'), merges: sum('merges'), tokens: sum('localTokens'),
      cost: sum('pricedTasks') ? sum('taskCost') / sum('pricedTasks') : null,
    });
  }
  const showMerges = metric === 'work' && linked() && !data.githubPending && (!data.githubPartial || data.merged > 0);
  const value = row => metric === 'work' ? row.completed : row.cost;
  const format = metric === 'work' ? n : money;
  const peak = Math.max(0, ...groups.map(row => Math.max(value(row) ?? 0, showMerges ? row.merges : 0)));
  const limit = metric === 'work' ? Math.max(4, Math.ceil(peak / 4) * 4) : Math.ceil(peak * 100) / 100 || 1;
  const band = (amount, kind) => `<i class="${kind}" style="height:${100 * (amount ?? 0) / limit}%"></i>`;
  const columns = groups.map(row => {
    const detail = `${row.title} · ${row.completed} tasks${showMerges ? ' · ' + row.merges + ' merged' : ''} · ${n(row.tokens)} local tokens · ${money(row.cost)} per task`;
    return `<button type="button" class="column" data-day aria-label="${safe(detail)}">${band(value(row), 'done')}${showMerges ? band(row.merges, 'merged') : ''}</button>`;
  }).join('');
  const most = groups.reduce((best, row) => row.completed > best.completed ? row : best);
  return `<div class="plot-wrap"><div class="axis" aria-hidden="true">${[4,3,2,1,0].map(i => `<span>${format(limit * i / 4)}</span>`).join('')}</div>
    <div class="plot work-plot">${columns}</div><div class="x-axis" aria-hidden="true">${groups.map((row, i) => `<span>${groups.length === 9 && i % 2 ? '' : row.label}</span>`).join('')}</div></div>
    <div class="legend"><span>${dot('done')}${metric === 'work' ? 'Editor tasks' : 'Cost per priced task'}</span>${showMerges ? '<span>' + dot('merged') + 'Merged PRs</span>' : ''}</div>
    <p class="day-note" role="status">${metric === 'work' ? most.completed ? 'Most tasks on ' + most.title + ' · ' + most.completed + ' completed' : 'No completed tasks in this selection.' : 'Average across fully priced tasks by completion date.'}</p>`;
}

function activityPanel() {
  return `<section class="panel hero"><div class="panel-head"><div><h2>${days === 1 ? 'Today' : days === 7 ? 'Daily activity' : 'Activity'}</h2><p>${days === 1 ? date(data.dates[0]) : days === 7 ? date(data.dates[0]) + ' – ' + date(data.dates.at(-1)) : 'Every ' + (days === 30 ? 5 : 10) + ' days'}</p></div>
    <select id="metric" aria-label="Chart metric">${option('work', 'Completed work', metric)}${option('cost', 'Cost per task', metric)}${option('tokens', 'Local token reviews', metric)}</select></div>
    <div id="activity">${metric === 'tokens' ? chart() : activity()}</div></section>`;
}

function distribution() {
  const key = data.completed ? 'completed' : 'tokens';
  const total = data.completed || data.totals.localTokens;
  const entries = data.projects.filter(row => row[key]).sort((a, b) => b[key] - a[key]);
  const slices = entries.slice(0, 4);
  if (entries.length > 4) slices.push({ label: 'Other projects', [key]: entries.slice(4).reduce((sum, p) => sum + p[key], 0) });
  const colors = ['#14836d', '#6c69c9', '#d5993b', '#c6634a', '#829393'];
  let offset = 0;
  const stops = slices.map((row, i) => {
    const start = offset;
    offset += row[key] / total * 100;
    return `${colors[i]} ${start}% ${offset}%`;
  }).join(',');
  const list = slices.map((row, i) => `<div class="slice"><i class="dot" style="background:${colors[i]}"></i>
    ${row.id ? `<button class="text-button" data-project="${safe(row.id)}" title="${safe(row.label)}">${safe(row.label)}</button>` : '<span>Other projects</span>'}
    <strong>${n(row[key])} · ${pct(row[key] / total)}</strong></div>`).join('');
  return `<section class="panel distribution"><h2>${data.completed ? 'Tasks' : 'Local tokens'} by project</h2>
    ${total ? `<div class="ring" style="background:conic-gradient(${stops})"><span><b>${n(total)}</b><small>${data.completed ? 'tasks' : 'tokens'}</small></span></div>${list}` : empty('No recorded work in this selection.')}</section>`;
}

function changes() {
  const { earlier, recent, medianMergeHours: hours, timedMerges } = data.insights;
  const span = row => `${date(row.start)} – ${date(row.end)}`;
  const rows = [['Completed tasks', 'completed', n], ['Cost per task', 'costPerTask', money]];
  if (linked() && !data.githubPartial && !data.githubPending) rows.splice(1, 0, ['Merged PRs', 'merges', n]);
  return `<section class="panel changes"><div class="panel-head"><div><h2>What changed</h2><p>${span(earlier)} → ${span(recent)} · Excludes today</p></div></div>
    ${rows.map(([title, key, format]) => {
      const scale = Math.max(earlier[key] ?? 0, recent[key] ?? 0) || 1;
      return `<div class="change"><span>${title}</span><div>${[earlier, recent].map(row => `<i style="width:${(row[key] ?? 0) / scale * 100}%"></i>`).join('')}</div>
        <strong>${format(earlier[key])} → ${format(recent[key])}</strong></div>`;
    }).join('')}
    <small class="panel-note">${hours != null ? 'Median time to merge · ' + (hours > 24 ? (hours / 24).toFixed(1) + ' d' : hours.toFixed(1) + ' h') + ' across ' + timedMerges + ' PRs' : 'A completed Codex turn counts as one task.'}</small></section>`;
}

function chart() {
  const stride = days <= 7 ? 1 : days === 30 ? 5 : 10;
  const bars = [];
  for (let i = 0; i < data.series.length; i += stride) {
    const slice = data.series.slice(i, i + stride);
    bars.push({
      date: slice[0].date, last: slice.at(-1).date,
      ...Object.fromEntries(Object.keys(categories).map((key) => [key, slice.reduce((sum, entry) => sum + entry[key], 0)])),
    });
  }
  const max = Math.max(1, ...bars.map((bar) => bar.useful + bar.waste + bar.unreviewed));
  const step = 10 ** Math.floor(Math.log10(max / 4));
  const line = Math.ceil(max / 4 / step) * step;
  const stack = bars.map((bar) => {
    const name = stride === 1 ? date(bar.date) : `${date(bar.date)}–${date(bar.last)}`;
    const total = bar.useful + bar.waste + bar.unreviewed;
    const details = Object.entries(categories).map(([key, value]) => `${value} ${regular.format(bar[key])}`).join(', ');
    return `<div tabindex="0" class="stick" role="img" aria-label="${safe(`${name}: ${details} tokens`)}">
      <div class="bands">${Object.keys(categories).map((key) => `<i class="band ${key}" style="height:${bar[key] / (line * 4) * 150}px"></i>`).join('')}</div>
      <span class="tip" aria-hidden="true">${safe(name)} · ${n(total)} tokens</span></div>`;
  }).join('');
  const labels = bars.map((bar, i) => `<span>${stride === 1 ? dayName.format(new Date(bar.date)) : i % 2 === 0 ? date(bar.date) : ''}</span>`).join('');
  return `<p class="assessment-note">${stride === 1 ? 'Daily usage by assessment' : `Usage per ${stride} days by assessment`}</p>
    <div class="plot-wrap"><div class="axis" aria-hidden="true">${[4, 3, 2, 1, 0].map((i) => `<span>${max === 1 ? (i === 0 ? '0' : '') : n(i * line)}</span>`).join('')}</div>
    <div class="plot">${stack}</div><div class="x-axis" aria-hidden="true">${labels}</div></div>
    <div class="legend">${Object.entries(categories).map(([key, label]) => `<span>${dot(key)}${label}</span>`).join('')}</div>`;
}
function tokenMix() {
  const { totals, daily } = data;
  const peak = Math.max(...daily.map(row => row.localTokens));
  const unit = 10 ** Math.max(0, Math.floor(Math.log10(peak / 4)));
  const tick = Math.ceil(peak / 4 / unit) * unit;
  const parts = row => [
    ['other', 'Other input', row.input - row.cached],
    ['cached', 'Cached input', row.cached],
    ['output', 'Output', row.output],
  ];
  const cacheRate = row => row.input ? pct(row.cached / row.input) : dash;
  const describe = row => `${date(row.date)} · ${regular.format(row.localTokens)} tokens · ${parts(row).map(([, label, value]) => regular.format(value) + ' ' + label.toLowerCase()).join(' · ')}`;
  const bars = daily.map((row, i) => {
    const selected = i === daily.length - 1;
    return `<button type="button" class="stick" data-day tabindex="${selected ? 0 : -1}" aria-pressed="${selected}" aria-label="${safe(describe(row))}">
      <span class="bands">${parts(row).map(([key, , value]) => `<i class="band ${key}" style="height:${value / (tick * 4) * 150}px"></i>`).join('')}</span>
      </button>`;
  }).join('');
  const stride = daily.length === 7 ? 1 : 5;
  const labels = daily.map((row, i) => `<span>${stride === 1 ? dayName.format(new Date(row.date)) : i % stride ? '' : date(row.date)}</span>`).join('');
  return `<section class="panel hero mix">
    <div class="panel-head"><div><h2>Daily token mix</h2><p>${regular.format(totals.localTokens)} local tokens · ${safe(data.timezone)}</p></div>
      <div class="cache-rate"><strong>${cacheRate(totals)}</strong> of input cached</div></div>
    <div class="plot-wrap"><div class="axis" aria-hidden="true">${[4,3,2,1,0].map(i => `<span>${n(i * tick)}</span>`).join('')}</div>
      <div class="mix-scroll" role="group" aria-label="Daily usage. Use the left and right arrows to inspect dates.">
        <div style="min-width:${daily.length * 13}px">
          <div class="plot">${bars}</div><div class="x-axis" aria-hidden="true">${labels}</div>
        </div>
      </div>
    </div>
    <div class="legend">${parts(totals).map(([key, label, value]) => `<span>${dot(key)}${label} <b>${n(value)}</b></span>`).join('')}</div>
    <div class="mix-details">
      <p class="day-note" role="status">${describe(daily.at(-1))}</p>
      <div><button type="button" data-step="-1" aria-label="Previous day"${daily.length < 2 ? " disabled" : ""}>←</button>
        <button type="button" data-step="1" aria-label="Next day" disabled>→</button></div>
    </div>
  </section>`;
}

const meter = fraction => `<div class="meter" aria-hidden="true"><i style="width:${fraction * 100}%"></i></div>`;

function taskSizes() {
  const { count, median, p90, max, bands } = data.taskSizes;
  const peak = Math.max(...bands.map(band => band.count));
  return `<section class="panel sizes"><div class="panel-head"><div><h2>Tokens per task</h2>
    <p>${count} of ${data.completed} completed tasks with local usage</p></div></div>
    ${count ? `<div class="size-summary">${[['Median', median], ['90th percentile', p90], ['Largest', max]].map(([label, value]) =>
      `<span title="${regular.format(value)} tokens"><small>${label}</small><strong>${n(value)}</strong></span>`).join('')}</div>
    <div class="histogram"><small>Tokens</small><small>Tasks</small><small>Token share</small>
      ${bands.map(row => `<div><span>${safe(row.label)}</span>${meter(row.count / peak)}<b>${regular.format(row.count)}<span class="sr-only"> tasks</span></b>
      <span>${(row.tokenShare * 100).toFixed(1)}%<span class="sr-only"> of completed-task tokens</span></span></div>`).join('')}</div>
    <small class="panel-note">Shares include only tokens recorded in this period up to task completion.</small>` : empty('No completed tasks with recorded usage in this selection.')}
  </section>`;
}

function modelUsage() {
  const rows = data.models.map(row => {
    const share = row.tokens / data.totals.localTokens;
    const coverage = !row.pricedTokens ? 'No pricing' : row.pricedTokens === row.tokens ? 'Fully priced'
      : `Partial · ${regular.format(row.pricedTokens)} tokens priced`;
    return `<div class="model-row">
      <div><strong>${safe(row.label)}</strong><b>${pct(share)}</b></div>
      ${meter(share)}
      <div><small>${regular.format(row.tokens)} tokens</small><small>${row.pricedTokens ? money(row.cost) + ' · ' : ''}${coverage}</small></div>
    </div>`;
  }).join('');
  return `<section class="panel models"><div class="panel-head"><div><h2>Local usage by model</h2><p>${(100 * data.totals.pricedTokens / data.totals.localTokens).toFixed(1)}% of tokens priced · Estimated costs cover priced usage only</p></div></div>
    ${rows}</section>`;
}

function usage() {
  const details = data.totals.localTokens
    ? `${tokenMix()}<div class="overview-grid lower">${taskSizes()}${modelUsage()}</div>`
    : `<section class="panel">${empty(data.tokenUsage.scope === 'account'
      ? 'No local task or model details for this period.' : 'No token usage for this selection. Try another period or source.')}</section>`;
  return usageSummary() + details;
}

function outcomes() {
  const { bucket, totals } = data;
  const ratio = (key) => totals.localTokens ? bucket[key] / totals.localTokens : 0;
  return `<section class="panel"><div class="panel-head"><div><h2>Token outcomes</h2><p>Based on local task reviews</p></div></div>
    <div class="outcome-body"><div class="ring" style="--useful:${ratio('useful') * 100}%;--assessed:${(ratio('useful') + ratio('waste')) * 100}%"><span><b>${totals.localTokens ? pct(1 - ratio('unreviewed')) : dash}</b><small>reviewed</small></span></div>
    <div class="outcome-list">${Object.entries(categories).map(([key, label]) => `<div><span class="outcome-label">${dot(key)}${label}</span><strong>${n(bucket[key])}</strong></div>`).join('')}</div></div>
    <small class="panel-note">${data.insights.reviewId ? `<button class="text-button review-next" data-task="${safe(data.insights.reviewId)}">Review largest unreviewed task · ${n(data.insights.reviewTokens)} tokens →</button>` : 'No completed tasks with usage awaiting review.'}</small></section>`;
}
function taskRows(list) {
  if (!list.length) return empty('No editor tasks for this selection. Codex turns and imported editor events appear here.');
  return table('Editor tasks', [['Task'], ['Outcome'], ['Tokens', true], ['Est. cost', true]], list.map((task) => {
    const canReview = task.id.startsWith('task:');
    const name = canReview ? `<button type="button" class="task-title" data-task="${safe(task.id)}">${safe(task.title)}</button>` : safe(task.title);
    const delivery = task.link ? ` · PR #${safe(task.link.number)} ${safe(task.link.status.toLowerCase())}` : task.suggestion ? ' · PR match suggested' : '';
    return `<tr><th scope="row"><span class="row-label">${name}<small>${safe([task.repository, task.source, task.status].filter(Boolean).join(' · '))}${delivery}</small></span></th>
      <td><span class="pill ${task.category}">${categories[task.category]}</span></td>
      <td class="table-num"><span class="compact-label" aria-hidden="true">Tokens</span>${n(task.tokens)}</td>
      <td class="table-num"><span class="compact-label" aria-hidden="true">Est. cost</span>${money(task.pricedTokens ? task.cost : null)}</td></tr>`;
  }).join(''), true);
}
function recent(all) {
  const rows = data.tasks.slice(0, all ? taskLimit : 6);
  return `<section class="panel"><div class="panel-head"><div><h2>${all ? 'Editor tasks' : 'Recent tasks'}</h2><p>Open a task to inspect local usage and review its outcome.</p></div>
    ${all ? '' : '<button type="button" class="text-button" data-page="tasks">View all ↗</button>'}</div>${taskRows(rows)}
    ${all && taskLimit < data.tasks.length ? '<button class="text-button" data-more>Show more tasks</button>' : ''}</section>`;
}
function delivery() {
  const list = data.delivery;
  return `<section class="panel"><div class="panel-head"><div><h2>GitHub activity</h2><p>${pushes(data.pushCount)} branch pushes${data.githubPushPartial ? ' (partial)' : ''} · ${n(data.merged)} merged pull requests</p></div></div>
    ${list.length ? table('GitHub activity', [['Activity'], ['Engineer'], ['Date'], ['Linked tokens', true]], list.map((item) => `<tr><th scope="row"><span class="row-label">
      ${validLink(item.url) ? `<a href="${safe(item.url)}" target="_blank" rel="noopener noreferrer">${safe(item.title)}</a>` : safe(item.title)}
      <small>${safe(item.repository)}${item.type === 'pr' ? ` #${item.number} · ${safe(item.status)}` : ''}</small></span></th>
      <td>${safe(item.engineer || 'Unassigned')}</td><td>${date(item.at)}</td><td class="table-num">${n(item.linkedUsage?.tokens)}</td></tr>`).join('')) : empty('No GitHub activity for this selection. Check your GitHub account in Sources.')}</section>`;
}
function engineers() {
  return `<section class="panel"><div class="panel-head"><div><h2>Output by engineer</h2><p>Token and cost estimates use local records.</p></div></div>
    ${data.engineers.length ? table('Engineer output', [['Engineer'], ['Editor tasks', true], ['Merged PRs', true], ['Pushes', true], ['Tokens', true], ['Est. cost', true]], data.engineers.map((item) =>
      `<tr><th scope="row">${safe(item.label)}</th><td class="table-num">${n(item.completed)}</td><td class="table-num">${n(item.merged)}</td><td class="table-num">${pushes(item.pushes)}</td><td class="table-num">${n(item.tokens)}</td><td class="table-num">${money(item.pricedTokens ? item.cost : null)}</td></tr>`).join('')) : empty('No engineer activity for this selection.')}</section>`;
}
function byUsage(title, label, list) {
  return `<section class="panel"><div class="panel-head"><h2>${title}</h2></div>
    ${list.length ? table(title, [[label], ['Tokens', true], ['Est. cost', true]], list.map((item) =>
      `<tr><th scope="row">${safe(item.label)}</th><td class="table-num">${n(item.tokens)}</td><td class="table-num">${money(item.pricedTokens ? item.cost : null)}</td></tr>`).join('')) : empty('No usage for this selection.')}</section>`;
}
function sources() {
  const { settings, sourcesStatus, models, sources: group } = data;
  return `<div class="stack">
    <section class="panel"><div class="panel-head"><div><h2>GitHub account</h2>
      <p>${settings.githubLogin ? 'Connected as @' + safe(settings.githubLogin) : settings.repositories.length ? 'Previously configured repositories are active.' : 'Sign in with gh auth login to connect this computer.'}</p></div></div>
      <p class="account-copy">Link local activity to your GitHub login. Track PRs you authored across accessible projects, whoever merged them. Push history can be delayed and covers up to 300 events from the last 30 days.</p>
      <div class="account-actions"><button type="button" class="primary" data-github="connect">${settings.githubLogin ? 'Reconnect' : 'Connect'} GitHub</button>
      ${linked() ? '<button type="button" class="secondary" data-github="disconnect">Disconnect</button>' : ''}</div>
    <form class="settings" id="settings">
      ${settings.githubLogin ? '' : `<label>Display name when offline<input required name="localEngineer" maxlength="80" value="${safe(settings.localEngineer)}"></label>`}
      <label>Timezone<input required name="timezone" maxlength="80" value="${safe(settings.timezone)}"></label>
      <button type="submit" class="primary">Save settings</button><p id="settings-status" role="status"></p>
    </form><ul class="source-list">${sourcesStatus.map(({ label, detail }) => `<li><strong>${safe(label)}</strong><small>${safe(detail)}</small></li>`).join('')}</ul>
    </section>
    ${byUsage('Local usage by source', 'Source', group)}${byUsage('Local usage by model', 'Model', models)}
  </div>`;
}

function render() {
  const [crumb, title, subtitle] = pageInfo[page];
  $('#crumb').textContent = crumb;
  $('#title').textContent = title;
  $('#subtitle').textContent = subtitle;
  document.querySelectorAll('nav button[data-page]').forEach((button) => {
    if (button.dataset.page === page) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-days]').forEach((button) => button.setAttribute('aria-pressed', String(+button.dataset.days === days)));
  if (!data) return;
  $('.period').hidden = page === 'sources';
  $('#filters').hidden = page === 'sources';
  $('#date-range').textContent = `${date(data.dates[0])} – ${date(data.dates.at(-1))}`;
  $('#account').textContent = $('#identity').textContent = data.settings.githubLogin ? '@' + data.settings.githubLogin : data.settings.localEngineer;
  function choices(id, label, items, selected) {
    const box = $(id);
    if (selected && !items.some(item => item.id === selected)) items.push({ id: selected, label: box.selectedOptions[0]?.text || selected });
    box.innerHTML = option('', label, selected) + items.map(item => option(item.id, item.label, selected)).join('');
  }
  const named = value => ({ id: value, label: value });
  choices('#repo', 'All projects', [...data.projectOptions], project);
  choices('#engineer', 'All engineers', data.engineerOptions.map(named), engineer);
  choices('#source', 'All sources', data.sourceOptions.map(named), source);
  const views = {
    overview: () => `<div class="overview-grid opening">${usageSummary()}${capacity()}</div>${stats()}<div class="overview-grid">${activityPanel()}${distribution()}</div>${signals()}<div class="overview-grid lower">${days === 1 ? "" : changes()}${outcomes()}</div>${recent(false)}`,
    usage,
    tasks: () => `<div class="stack">${recent(true)}${delivery()}</div>`,
    engineers: () => `<div class="overview-grid">${activityPanel()}${distribution()}</div>${engineers()}`,
    sources,
  };
  $('#content').innerHTML = views[page]();
  const scroll = $('.mix-scroll');
  if (scroll) scroll.scrollLeft = scroll.scrollWidth;
}

async function load(refresh = false, reuse = false) {
  const request = ++sequence;
  taskLimit = 40;
  $('#refresh').disabled = true;
  $('#notice').textContent = refresh ? 'Refreshing data…' : data ? '' : 'Loading OpenToken…';
  try {
    const input = { days, project, source, engineer };
    let result = await call('snapshot', { ...input, refresh, reuse, preview: !data });
    if (request !== sequence) return;
    if (result.githubPending || result.accountPending) {
      data = result;
      $('#notice').textContent = 'Syncing account…';
      render();
      result = await call('snapshot', { ...input, reuse: true });
    }
    if (request !== sequence) return;
    data = result;
    $('#notice').textContent = data.githubPartial ? 'GitHub data is incomplete. Check Sources for details.' : '';
    render();
  } catch (error) {
    if (request === sequence) $('#notice').textContent = error.message;
  } finally {
    if (request === sequence) $('#refresh').disabled = false;
  }
}

function openReview(id) {
  activeTask = data.tasks.find((item) => item.id === id);
  if (!activeTask) return;
  const form = $('#review-form');
  form.elements.title.value = activeTask.title;
  form.elements.category.value = activeTask.category;
  const selected = activeTask.linkedPrId ?? '';
  const prs = data.pullRequests.filter((pr) => !activeTask.repository || activeTask.repository === pr.repository || activeTask.repository === pr.headRepository || pr.id === selected);
  form.elements.prId.innerHTML = option('', 'No pull request', selected) +
    (selected && !activeTask.link ? option(selected, 'Keep saved link · ' + selected, selected) : '') + prs.map((pr) => option(pr.id, `#${pr.number} · ${pr.title}`, selected)).join('');
  $('#review-summary').textContent = `${regular.format(activeTask.tokens)} tokens in this period · ${regular.format(activeTask.cached)} cached input · ${activeTask.pricedTokens ? money(activeTask.cost) + ' estimated' : 'Cost unavailable'}`;
  $('#suggestion').textContent = activeTask.suggestion ? `Suggested PR #${activeTask.suggestion.number} based on repository, branch, engineer and time. Select the PR to confirm.` : '';
  $('#review-error').textContent = '';
  $('#review-dialog').showModal();
}

document.addEventListener('click', (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest('button');
  const link = event.target.closest('a[href]');
  if (link && (app || vscode) && validLink(link.href)) {
    event.preventDefault();
    if (app) app.openLink({ url: link.href }).catch(() => { $('#notice').textContent = 'Could not open GitHub.'; });
    else vscode.postMessage({ action: 'open', input: { url: link.href } });
  }
  if (!button) return;
  if (button.dataset.step) {
    const selected = $('.mix [aria-pressed="true"]');
    const target = button.dataset.step === '1' ? selected.nextElementSibling : selected.previousElementSibling;
    if (target) {
      inspect({ target });
      target.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      if (button.disabled) target.focus();
    }
  }
  if (button.hasAttribute('data-more')) { taskLimit += 40; render(); }
  if (button.dataset.github) void changeAccount(button.dataset.github);
  if (button.dataset.project) {
    project = button.dataset.project;
    void load(false, true);
  }
  if (button.dataset.page) {
    page = button.dataset.page;
    window.scrollTo(0, 0);
    render();
  }
  if (button.dataset.days) {
    days = Number(button.dataset.days);
    document.querySelectorAll('[data-days]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
    void load();
  }
  if (button.dataset.task) openReview(button.dataset.task);
  if (button.id === 'refresh') void load(true);
});
async function changeAccount(github) {
  const actions = document.querySelectorAll('[data-github], #settings button');
  actions.forEach(button => { button.disabled = true; });
  $('#notice').textContent = 'Updating GitHub connection…';
  try {
    await call('configure', { github });
    project = engineer = source = '';
    await load(true);
  } catch (error) { $('#notice').textContent = error.message; }
  finally { actions.forEach(button => { button.disabled = false; }); }
}
function inspect({ target, type }) {
  const bar = target.closest('[data-day]');
  if (!bar || (type === 'pointerover' && bar.matches('.mix .stick'))) return;
  if (bar.matches('.mix .stick') && bar.tabIndex !== 0) {
    const previous = $('.mix [aria-pressed="true"]');
    previous.tabIndex = -1;
    previous.setAttribute('aria-pressed', 'false');
    bar.tabIndex = 0;
    bar.setAttribute('aria-pressed', 'true');
    $('[data-step="-1"]').disabled = !bar.previousElementSibling;
    $('[data-step="1"]').disabled = !bar.nextElementSibling;
  }
  const note = $('.day-note');
  if (note) note.textContent = bar.getAttribute('aria-label');
}
$('#content').addEventListener('pointerover', inspect);
$('#content').addEventListener('focusin', inspect);
$('#content').addEventListener('click', inspect);
$('#content').addEventListener('keydown', event => {
  const bar = event.target.closest('.mix .stick');
  if (!bar) return;
  const next = { ArrowLeft: bar.previousElementSibling, ArrowRight: bar.nextElementSibling,
    Home: bar.parentElement.firstElementChild, End: bar.parentElement.lastElementChild };
  if (Object.hasOwn(next, event.key)) {
    event.preventDefault();
    next[event.key]?.focus();
  }
});
$('#content').addEventListener('change', ({ target }) => {
  if (target.id !== 'metric') return;
  metric = target.value;
  $('#activity').innerHTML = metric === 'tokens' ? chart() : activity();
});
$('#repo').addEventListener('change', ({ target }) => { project = target.value; void load(false, true); });
$('#engineer').addEventListener('change', ({ target }) => { engineer = target.value; void load(false, true); });
$('#source').addEventListener('change', ({ target }) => { source = target.value; void load(false, true); });
document.addEventListener('submit', async (event) => {
  if (event.target.id !== 'review-form' && event.target.id !== 'settings') return;
  const form = event.target;
  if (event.submitter?.formMethod === 'dialog') return;
  event.preventDefault();
  const values = Object.fromEntries(new FormData(form));
  if (event.submitter) event.submitter.disabled = true;
  try {
    if (form.id === 'review-form') {
      await call('review', { ...values, id: activeTask.id });
      $('#review-dialog').close();
    } else {
      $('#settings-status').textContent = 'Syncing…';
      await call('configure', values);
      project = engineer = source = '';
    }
    await load(form.id === 'settings');
  } catch (error) {
    $(form.id === 'review-form' ? '#review-error' : '#settings-status').textContent = error.message;
  } finally {
    if (event.submitter) event.submitter.disabled = false;
  }
});

// Keep reset times current without moving focus or touching an open review.
setInterval(() => {
  if (document.hidden || !data) return;
  const panel = $('.allowance');
  if (panel) panel.outerHTML = capacity();
}, 30_000);
render();
void load();
