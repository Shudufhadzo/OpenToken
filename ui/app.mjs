
const $ = (selector, root = document) => root.querySelector(selector);
const pageInfo = {
  overview: ['Overview', 'Productivity', 'Editor tasks, GitHub delivery and estimated costs.'],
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
  app = new App({ name: 'OpenToken', version: '0.7.0' });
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
function stats() {
  const { totals, completed, merged, daily, insights, dailySummary } = data;
  const pending = data.githubPending || data.githubPartial;
  const items = [
    ['Completed tasks', n(completed), `${insights.activeDays} of ${daily.length} days with completions`, 'completed'],
    linked() ? ['Merged PRs', pending && !merged ? dash : n(merged), pending ? 'Incomplete GitHub data' : `${n(data.pushCount)} observed pushes`, 'merges']
      : ['Tasks with usage', n(dailySummary.tasksWithUsage), `${n(data.averageCompletedTokens)} tokens per task`, 'tasksWithUsage'],
    ['Total tokens', n(totals.tokens), `${n(totals.cached)} cached input`, 'tokens'],
    ['Estimated cost', money(totals.pricedTokens ? totals.cost : null), totals.pricedTokens ? `${pct(totals.pricedTokens / totals.tokens)} of tokens priced` : 'No priced usage', 'estimatedCost'],
  ];
  return `<div class="stats">${items.map(([title, value, hint, key]) => {
    const values = daily.map(day => day[key] ?? 0);
    const peak = Math.max(...values);
    const points = values.map((v, i) => `${i * 80 / (daily.length - 1)},${25 - (v * 22 / (peak || 1))}`).join(' ');
    const spark = peak ? `<svg aria-hidden="true" viewBox="-2 0 84 28"><polyline points="${points}" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="2.4"/></svg>` : '';
    return `<article class="stat"><span class="stat-label">${title}</span><div><strong>${value}</strong>${spark}</div><small>${hint}</small></article>`;
  }).join('')}</div>`;
}

function activity() {
  const stride = days === 7 ? 1 : days === 30 ? 5 : 10;
  const groups = [];
  for (let i = 0; i < data.daily.length; i += stride) {
    const rows = data.daily.slice(i, i + stride);
    const sum = key => rows.reduce((total, day) => total + day[key], 0);
    const start = rows[0].date;
    const last = rows.at(-1).date;
    groups.push({
      label: stride === 1 ? dayName.format(new Date(start)) : date(start),
      title: stride === 1 ? date(start) : `${date(start)} – ${date(last)}`,
      completed: sum('completed'), merges: sum('merges'), tokens: sum('tokens'),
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
    const detail = `${row.title} · ${row.completed} tasks${showMerges ? ' · ' + row.merges + ' merged' : ''} · ${n(row.tokens)} tokens · ${money(row.cost)} per task`;
    return `<button type="button" class="column" data-day aria-label="${safe(detail)}">${band(value(row), 'done')}${showMerges ? band(row.merges, 'merged') : ''}</button>`;
  }).join('');
  const most = groups.reduce((best, row) => row.completed > best.completed ? row : best);
  return `<div class="plot-wrap"><div class="axis" aria-hidden="true">${[4,3,2,1,0].map(i => `<span>${format(limit * i / 4)}</span>`).join('')}</div>
    <div class="plot work-plot">${columns}</div><div class="x-axis" aria-hidden="true">${groups.map((row, i) => `<span>${groups.length === 9 && i % 2 ? '' : row.label}</span>`).join('')}</div></div>
    <div class="legend"><span>${dot('done')}${metric === 'work' ? 'Editor tasks' : 'Cost per priced task'}</span>${showMerges ? '<span>' + dot('merged') + 'Merged PRs</span>' : ''}</div>
    <p class="day-note" role="status">${metric === 'work' ? most.completed ? 'Most tasks on ' + most.title + ' · ' + most.completed + ' completed' : 'No completed tasks in this selection.' : 'Average across fully priced tasks by completion date.'}</p>`;
}

function activityPanel() {
  return `<section class="panel hero"><div class="panel-head"><div><h2>${days === 7 ? 'Daily activity' : 'Activity'}</h2><p>${days === 7 ? date(data.dates[0]) + ' – ' + date(data.dates.at(-1)) : 'Every ' + (days === 30 ? 5 : 10) + ' days'}</p></div>
    <select id="metric" aria-label="Chart metric">${option('work', 'Completed work', metric)}${option('cost', 'Cost per task', metric)}${option('tokens', 'Token activity', metric)}</select></div>
    <div id="activity">${metric === 'tokens' ? chart() : activity()}</div></section>`;
}

function distribution() {
  const key = data.completed ? 'completed' : 'tokens';
  const total = data.completed || data.totals.tokens;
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
  return `<section class="panel distribution"><h2>${data.completed ? 'Tasks' : 'Tokens'} by project</h2>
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
  const stride = days === 7 ? 1 : days === 30 ? 5 : 10;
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
function outcomes() {
  const { bucket, totals } = data;
  const ratio = (key) => totals.tokens ? bucket[key] / totals.tokens : 0;
  return `<section class="panel"><div class="panel-head"><div><h2>Token outcomes</h2><p>Based on task reviews</p></div></div>
    <div class="outcome-body"><div class="ring" style="--useful:${ratio('useful') * 100}%;--assessed:${(ratio('useful') + ratio('waste')) * 100}%"><span><b>${totals.tokens ? pct(1 - ratio('unreviewed')) : dash}</b><small>reviewed</small></span></div>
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
  return `<section class="panel"><div class="panel-head"><div><h2>${all ? 'Editor tasks' : 'Recent tasks'}</h2><p>Open a task to inspect usage and review its outcome.</p></div>
    ${all ? '' : '<button type="button" class="text-button" data-page="tasks">View all ↗</button>'}</div>${taskRows(rows)}
    ${all && taskLimit < data.tasks.length ? '<button class="text-button" data-more>Show more tasks</button>' : ''}</section>`;
}
function delivery() {
  const list = data.delivery;
  return `<section class="panel"><div class="panel-head"><div><h2>GitHub activity</h2><p>${n(data.pushCount)} branch pushes · ${n(data.merged)} merged pull requests</p></div></div>
    ${list.length ? table('GitHub activity', [['Activity'], ['Engineer'], ['Date'], ['Linked tokens', true]], list.map((item) => `<tr><th scope="row"><span class="row-label">
      ${validLink(item.url) ? `<a href="${safe(item.url)}" target="_blank" rel="noopener noreferrer">${safe(item.title)}</a>` : safe(item.title)}
      <small>${safe(item.repository)}${item.type === 'pr' ? ` #${item.number} · ${safe(item.status)}` : ''}</small></span></th>
      <td>${safe(item.engineer || 'Unassigned')}</td><td>${date(item.at)}</td><td class="table-num">${n(item.linkedUsage?.tokens)}</td></tr>`).join('')) : empty('No GitHub activity for this selection. Check your GitHub account in Sources.')}</section>`;
}
function engineers() {
  return `<section class="panel"><div class="panel-head"><div><h2>Output by engineer</h2><p>Completed tasks, merges and pushes are counted independently.</p></div></div>
    ${data.engineers.length ? table('Engineer output', [['Engineer'], ['Editor tasks', true], ['Merged PRs', true], ['Pushes', true], ['Tokens', true], ['Est. cost', true]], data.engineers.map((item) =>
      `<tr><th scope="row">${safe(item.label)}</th><td class="table-num">${n(item.completed)}</td><td class="table-num">${n(item.merged)}</td><td class="table-num">${n(item.pushes)}</td><td class="table-num">${n(item.tokens)}</td><td class="table-num">${money(item.pricedTokens ? item.cost : null)}</td></tr>`).join('')) : empty('No engineer activity for this selection.')}</section>`;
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
    ${byUsage('Usage by source', 'Source', group)}${byUsage('Usage by model', 'Model', models)}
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
    overview: () => `${stats()}<div class="overview-grid">${activityPanel()}${distribution()}</div><div class="overview-grid lower">${changes()}${outcomes()}</div>${recent(false)}`,
    tasks: () => `<div class="stack">${recent(true)}${delivery()}</div>`,
    engineers: () => `<div class="overview-grid">${activityPanel()}${distribution()}</div>${engineers()}`,
    sources,
  };
  $('#content').innerHTML = views[page]();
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
    if (result.githubPending) {
      data = result;
      $('#notice').textContent = 'Local activity ready · Syncing GitHub…';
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
  if (button.hasAttribute('data-more')) { taskLimit += 40; render(); }
  if (button.dataset.github) void changeAccount(button.dataset.github);
  if (button.dataset.project) {
    project = button.dataset.project;
    void load(false, true);
  }
  if (button.dataset.page) {
    page = button.dataset.page;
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
function inspect({ target }) {
  const bar = target.closest('[data-day]');
  if (!bar) return;
  const note = $('.day-note');
  if (note) note.textContent = bar.getAttribute('aria-label');
}
$('#content').addEventListener('pointerover', inspect);
$('#content').addEventListener('focusin', inspect);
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

render();
void load();
