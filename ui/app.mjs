import { App } from '@modelcontextprotocol/ext-apps';

const $ = (selector, root = document) => root.querySelector(selector);
const pageInfo = {
  overview: ['Overview', 'Usage overview', 'See tokens, estimated costs, and completed tasks.'],
  tasks: ['Tasks', 'Tasks and GitHub activity', 'Review tasks and link them to pull requests.'],
  engineers: ['Engineers', 'Work by engineer', 'Compare completed tasks, merged pull requests, and token use.'],
  sources: ['Sources', 'Data sources', 'Manage local usage and the GitHub repositories you track.'],
};
const categories = { useful: 'Useful', waste: 'Marked waste', unreviewed: 'Unreviewed' };
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
const regular = new Intl.NumberFormat('en');
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const dateDisplay = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayName = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });
const dash = '—';
let page = 'overview', days = 7, repo = '', source = '', data, activeTask, sequence = 0;

const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (key) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[key]);
const n = (value) => value == null ? dash : compact.format(value);
const money = (value) => value == null ? dash : usd.format(value);
const pct = (value) => `${Math.round(value * 100)}%`;
const date = (value) => dateDisplay.format(new Date(value));
const validLink = (url) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|commit\/[a-f\d]{40})$/i.test(url ?? '');
const option = (value, label, selected) => `<option value="${safe(value)}"${value === selected ? ' selected' : ''}>${safe(label)}</option>`;
const dot = (category) => `<i class="dot ${category}" aria-hidden="true"></i>`;
const empty = (message) => `<p class="empty">${safe(message)}</p>`;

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
} else if (window.parent !== window) {
  app = new App({ name: 'OpenToken', version: '0.1.0' });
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
  const { totals, pricedPerMillion, completed, merged, averageCompletedTokens } = data;
  const rate = totals.tokens ? pct(totals.pricedTokens / totals.tokens) : '0%';
  const items = [
    ['Total tokens', n(totals.tokens), `${n(totals.cached)} cached input`],
    ['Estimated cost', money(totals.pricedTokens ? totals.cost : null), totals.pricedTokens ? `USD · ${rate} of tokens priced` : 'No priced usage'],
    ['Avg. cost / 1M tokens', money(pricedPerMillion), 'Across priced tokens'],
    ['Completed editor tasks', n(completed), `${n(merged)} merged PRs · ${n(averageCompletedTokens)} avg. tokens/task`],
  ];
  return `<div class="stats">${items.map(([title, value, hint]) => `<article class="stat"><span class="stat-label">${safe(title)}</span><strong>${safe(value)}</strong><small>${safe(hint)}</small></article>`).join('')}</div>`;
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
  return `<section class="panel"><div class="panel-head"><div><h2>Token activity</h2><p>${stride === 1 ? 'Daily usage by assessment' : `Usage per ${stride} days by assessment`}</p></div></div>
    <div class="plot-wrap"><div class="axis" aria-hidden="true">${[4, 3, 2, 1, 0].map((i) => `<span>${max === 1 ? (i === 0 ? '0' : '') : n(i * line)}</span>`).join('')}</div>
    <div class="plot">${stack}</div><div class="x-axis" aria-hidden="true">${labels}</div></div>
    <div class="legend">${Object.entries(categories).map(([key, label]) => `<span>${dot(key)}${label}</span>`).join('')}</div></section>`;
}
function outcomes() {
  const { bucket, totals } = data;
  const ratio = (key) => totals.tokens ? bucket[key] / totals.tokens : 0;
  return `<section class="panel"><div class="panel-head"><div><h2>Token outcomes</h2><p>Based on task reviews</p></div></div>
    <div class="outcome-body"><div class="ring" style="--useful:${ratio('useful') * 100}%;--assessed:${(ratio('useful') + ratio('waste')) * 100}%"><span><b>${totals.tokens ? pct(ratio('useful')) : dash}</b><small>useful</small></span></div>
    <div class="outcome-list">${Object.entries(categories).map(([key, label]) => `<div><span class="outcome-label">${dot(key)}${label}</span><strong>${n(bucket[key])}</strong></div>`).join('')}</div></div>
    <small class="panel-note">Review a task to mark its tokens as useful or wasteful.</small></section>`;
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
  const rows = all ? data.tasks : data.tasks.slice(0, 6);
  return `<section class="panel"><div class="panel-head"><div><h2>${all ? 'Editor tasks' : 'Recent tasks'}</h2><p>Open a task to inspect usage and review its outcome.</p></div>
    ${all ? '' : '<button type="button" class="text-button" data-page="tasks">View all ↗</button>'}</div>${taskRows(rows)}</section>`;
}
function delivery() {
  const list = data.delivery;
  return `<section class="panel"><div class="panel-head"><div><h2>GitHub activity</h2><p>${n(data.pushCount)} branch pushes · ${n(data.merged)} merged pull requests</p></div></div>
    ${list.length ? table('GitHub activity', [['Activity'], ['Engineer'], ['Date'], ['Linked tokens', true]], list.map((item) => `<tr><th scope="row"><span class="row-label">
      ${validLink(item.url) ? `<a href="${safe(item.url)}" target="_blank" rel="noopener noreferrer">${safe(item.title)}</a>` : safe(item.title)}
      <small>${safe(item.repository)}${item.type === 'pr' ? ` #${item.number} · ${safe(item.status)}` : ''}</small></span></th>
      <td>${safe(item.engineer || 'Unassigned')}</td><td>${date(item.at)}</td><td class="table-num">${n(item.linkedUsage?.tokens)}</td></tr>`).join('')) : empty('No GitHub activity for this selection. Add repositories in Sources.')}</section>`;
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
    <section class="panel"><div class="panel-head"><div><h2>Connections</h2><p>OpenToken uses your existing GitHub command-line sign-in.</p></div></div>
    <form class="settings" id="settings">
      <label>GitHub repositories<input name="repositories" placeholder="owner/repo, owner/another-repo" value="${safe(settings.repositories.join(', '))}"></label>
      <label>Local engineer or GitHub login<input required name="localEngineer" maxlength="80" value="${safe(settings.localEngineer)}"></label>
      <label>Timezone<input required name="timezone" maxlength="80" value="${safe(settings.timezone)}"></label>
      <button type="submit" class="primary">Save and sync</button><p id="settings-status" role="status"></p>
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
  $('#repo').innerHTML = option('', 'All repositories', repo) + data.repositories.map((item) => option(item, item, repo)).join('');
  $('#source').innerHTML = option('', 'All sources', source) + data.sourceOptions.map((item) => option(item, item, source)).join('');
  const views = {
    overview: () => `${stats()}<div class="overview-grid">${chart()}${outcomes()}</div>${recent(false)}`,
    tasks: () => `<div class="stack">${recent(true)}${delivery()}</div>`,
    engineers,
    sources,
  };
  $('#content').innerHTML = views[page]();
}

async function load(refresh = false) {
  const request = ++sequence;
  $('#refresh').disabled = true;
  $('#notice').textContent = refresh ? 'Refreshing data…' : data ? '' : 'Loading OpenToken…';
  try {
    const result = await call('snapshot', { days, repo, source, refresh });
    if (request !== sequence) return;
    data = result;
    $('#notice').textContent = '';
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
  const selected = activeTask.link?.id ?? '';
  const prs = data.pullRequests.filter((pr) => !activeTask.repository || activeTask.repository === pr.repository || activeTask.repository === pr.headRepository || pr.id === selected);
  form.elements.prId.innerHTML = option('', 'No pull request', selected) + prs.map((pr) => option(pr.id, `#${pr.number} · ${pr.title}`, selected)).join('');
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
$('#repo').addEventListener('change', ({ target }) => { repo = target.value; void load(); });
$('#source').addEventListener('change', ({ target }) => { source = target.value; void load(); });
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
      await call('configure', { ...values, repositories: values.repositories.split(/[\s,]+/).filter(Boolean) });
      repo = ''; source = '';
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
