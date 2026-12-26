import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { iso, repository, text } from './events.mjs';

const exec = promisify(execFile);
const pageSize = 30;
const pageLimit = 20;
const syncTimeout = 90_000;

async function readPage(endpoint, params, timeout) {
  const args = ['api', '--include', '--method', endpoint === 'graphql' ? 'POST' : 'GET', '--hostname', 'github.com', endpoint];
  for (const [key, value] of Object.entries(params)) args.push('-f', `${key}=${value}`);
  const boundary = /\r?\n\r?\n/;
  const { stdout } = await exec('gh', args, { windowsHide: true, timeout, maxBuffer: 20_000_000 });
  const headerEnd = boundary.exec(stdout);
  if (!headerEnd) throw new Error('GitHub response headers are missing.');
  const headers = stdout.slice(0, headerEnd.index);
  const link = headers.match(/^link:\s*(.+)$/im)?.[1].match(/<([^>]+)>;\s*rel="next"/)?.[1];
  const next = link ? new URL(link).searchParams : null;
  return {
    items: JSON.parse(stdout.slice(headerEnd.index + headerEnd[0].length)),
    next: next ? Object.fromEntries([...next].filter(([key]) => ['page', 'after', 'before'].includes(key))) : null,
  };
}

async function readPages(endpoint, params, read, isRecent, size = pageSize) {
  const items = [];
  const deadline = Date.now() + syncTimeout;
  let next = {};
  for (let page = 1; page <= pageLimit; page++) {
    const remaining = deadline - Date.now();
    if (remaining < 1000) return { items, capped: true };
    let result;
    try { result = await read(endpoint, { ...params, per_page: size, ...next }, remaining); }
    catch (error) { if (page > 1) return { items, capped: true }; throw error; }
    const batch = Array.isArray(result) ? result : result.items;
    items.push(...batch.filter(isRecent));
    next = result.next;
    if (!next || !Object.keys(next).length || batch.some((item) => !isRecent(item))) return { items, capped: false };
  }
  return { items, capped: true };
}

export async function readGitHub(repo, cutoff, read = readPage) {
  const name = repository(repo);
  if (!name) throw new Error('Enter a GitHub repository as owner/repo.');
  const path = `repos/${name}`;
  const afterCutoff = (date) => +new Date(date) >= cutoff;
  const [pulls, activity] = await Promise.allSettled([
    readPages(`${path}/pulls`, { state: 'all', sort: 'updated', direction: 'desc' }, read, (item) => afterCutoff(item.updated_at)),
    readPages(`${path}/activity`, { direction: 'desc', time_period: 'quarter' }, read, (item) => afterCutoff(item.timestamp)),
  ]);
  const errors = [];
  const failed = (result, name) => {
    if (result.status === 'fulfilled') {
      if (result.value.capped) errors.push(`${name} is partial. Refresh to retry the remaining history.`);
      return false;
    }
    errors.push(`${name} unavailable. Check GitHub CLI sign-in, repository access and connection.`);
    return true;
  };
  const pullRequests = failed(pulls, 'Pull requests') ? [] : pulls.value.items.map((item) => ({
    id: `github:${name}#${item.number}`, source: 'GitHub', type: 'pr', number: item.number,
    repository: name, title: text(item.title), engineer: text(item.user?.login, 80),
    url: `https://github.com/${name}/pull/${item.number}`, branch: text(item.head?.ref, 255),
    headRepository: repository(item.head?.repo?.full_name), head: text(item.head?.sha),
    at: iso(item.created_at), updatedAt: iso(item.updated_at), closedAt: iso(item.closed_at),
    mergedAt: iso(item.merged_at), status: item.merged_at ? 'Merged' : item.state === 'closed' ? 'Closed' : 'Open',
  }));
  const pushes = failed(activity, 'Push activity') ? [] : activity.value.items
    .filter((item) => ['push', 'force_push', 'branch_creation'].includes(item.activity_type) && item.ref?.startsWith('refs/heads/'))
    .map((item) => ({
      id: `push:${name}:${item.id}`, source: 'GitHub', type: 'push', repository: name, branch: item.ref.slice(11),
      engineer: text(item.actor?.login, 80), at: iso(item.timestamp), head: text(item.after),
      title: `Push to ${item.ref.slice(11)}`,
      url: /^[a-f0-9]{40}$/i.test(item.after ?? '') ? `https://github.com/${name}/commit/${item.after}` : '',
    }));
  return { pullRequests, pushes, errors, pushUnavailable: activity.status === 'rejected' };
}

// Pin the authenticated account by GitHub ID. A CLI account switch must never
// silently move a person's local history to somebody else's dashboard.
export async function signedInAccount(read = readPage) {
  try {
    const { items } = await read('user', {}, 50_000);
    if (items?.node_id && items.login && /^[a-z0-9-]+$/i.test(items.login)) {
      return { id: items.node_id, login: items.login };
    }
  } catch { /* Keep CLI output and environment details private. */ }
  throw new Error('Sign in to github.com with gh auth login, then connect again.');
}

const authoredPulls = `query OpenToken($cursor:String) {
  viewer {
    id login
    pullRequests(first:16, after:$cursor, orderBy:{field:UPDATED_AT, direction:DESC}) {
      nodes {
        number title state createdAt updatedAt closedAt mergedAt headRefName headRefOid
        isDraft additions deletions changedFiles reviewDecision commits { totalCount }
        statusCheckRollup { state }
        author { login } repository { nameWithOwner } headRepository { nameWithOwner }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`;

// A rollup on 100 PRs can time out on large repositories. If GitHub
// rejects the detailed fields, keep the original delivery feed available.
const basicPulls = authoredPulls.replace('first:16', 'first:100')
  .replace(/isDraft[\s\S]*?statusCheckRollup \{ state \}/, '');

function accountPull(item, login) {
  const name = repository(item?.repository?.nameWithOwner);
  if (!name || !item.number || item.author?.login?.toLowerCase() !== login.toLowerCase()) return null;
  return {
    id: `github:${name}#${item.number}`, source: 'GitHub', type: 'pr', number: item.number,
    repository: name, title: text(item.title), engineer: login, url: `https://github.com/${name}/pull/${item.number}`,
    branch: text(item.headRefName, 255), headRepository: repository(item.headRepository?.nameWithOwner), head: text(item.headRefOid),
    at: iso(item.createdAt), updatedAt: iso(item.updatedAt), closedAt: iso(item.closedAt), mergedAt: iso(item.mergedAt),
    status: item.mergedAt ? 'Merged' : item.state === 'CLOSED' ? 'Closed' : 'Open',
    draft: item.isDraft, additions: item.additions, deletions: item.deletions, files: item.changedFiles,
    commits: item.commits?.totalCount, checks: item.statusCheckRollup?.state, review: item.reviewDecision,
  };
}

async function accountPushes(login, cutoff, read) {
  const result = await readPages(`users/${login}/events`, {}, read, item => Date.parse(item.created_at) >= cutoff, 100);
  const pushes = new Map();
  for (const item of result.items) {
    const name = repository(item.repo?.name);
    const ref = item.payload?.ref;
    if (item.type !== 'PushEvent' || !item.id || !name || item.actor?.login?.toLowerCase() !== login.toLowerCase()
      || !ref?.startsWith('refs/heads/')) continue;
    const head = text(item.payload.head);
    const id = `push:${name}:${item.id}`;
    pushes.set(id, {
      id, source: 'GitHub', type: 'push', repository: name, branch: ref.slice(11), engineer: login,
      at: iso(item.created_at), head, title: `Push to ${ref.slice(11)}`,
      url: /^[a-f0-9]{40}$/i.test(head) ? `https://github.com/${name}/commit/${head}` : '',
    });
  }
  return { pushes: [...pushes.values()], capped: result.capped || result.items.length >= 300,
    oldest: Date.parse(result.items.at(-1)?.created_at) };
}

// Open work is a point-in-time queue. Fetch independently of the date cutoff
// so a quiet week does not hide a PR awaiting action.
async function readOpenWork(account, read) {
  const from = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const query = `query OpenTokenQueue($from:DateTime!) {
    viewer {
      id login
      contributionsCollection(from:$from) {
        totalCommitContributions totalIssueContributions totalPullRequestReviewContributions
        totalPullRequestContributions
      }
      backlog:pullRequests(first:20, states:OPEN, orderBy:{field:UPDATED_AT,direction:DESC}) {
        totalCount
        nodes {
          number title state createdAt updatedAt isDraft reviewDecision statusCheckRollup { state }
          author { login } repository { nameWithOwner }
        }
      }
    }
  }`;
  const { items } = await read('graphql', { query, from }, 20_000);
  const viewer = items?.data?.viewer;
  if (!viewer || viewer.id !== account.id || viewer.login !== account.login) throw Error();
  if (!viewer.backlog) return {};
  const c = viewer.contributionsCollection;
  return { openPulls: viewer.backlog.nodes.map(node => accountPull(node, account.login)).filter(Boolean),
    openCount: viewer.backlog.totalCount,
    contributions: c ? { commits: c.totalCommitContributions, issues: c.totalIssueContributions,
      reviews: c.totalPullRequestReviewContributions, pulls: c.totalPullRequestContributions } : null };
}

export async function readAccountActivity(account, cutoff, read = readPage) {
  const { login, id } = account;
  const pulls = new Map();
  const errors = [];
  const deadline = Date.now() + syncTimeout;
  let cursor;
  // Request the two feeds concurrently. Only expose events after checking
  // the viewer's stable identity on the authenticated PR connection.
  if (!id || !login || !/^[a-z0-9-]+$/i.test(login)) throw new Error('Reconnect GitHub in Sources.');
  const activity = accountPushes(login, cutoff, read).catch(() => null);
  const queue = readOpenWork(account, read).catch(() => null);
  let verified = false;
  let query = authoredPulls;
  for (let page = 0; page < pageLimit; page++) {
    try {
      const remaining = deadline - Date.now();
      if (remaining < 1000) throw new Error();
      const request = () => read('graphql', { query, ...(cursor ? { cursor } : {}) }, Math.max(1, deadline - Date.now()));
      const { items } = await request().catch(error => {
        if (query === basicPulls || deadline - Date.now() < 1000) throw error;
        query = basicPulls;
        errors.push('Some GitHub check and change details are unavailable.');
        return request();
      });
      const viewer = items?.data?.viewer;
      if (!viewer?.id) throw new Error();
      if (viewer.id !== id || viewer.login !== login) {
        return { pullRequests: [], pushes: [], pushUnavailable: true, errors: [`GitHub sign-in changed. Reconnect in Sources or switch back to @${login}.`] };
      }
      verified = true;
      const { nodes, pageInfo } = viewer.pullRequests;
      let older = false;
      for (const node of nodes) {
        if (Date.parse(node?.updatedAt) < cutoff) { older = true; continue; }
        const pull = accountPull(node, login);
        if (pull) pulls.set(pull.id, pull);
      }
      if (items.errors?.length) throw new Error();
      if (older || !pageInfo.hasNextPage) break;
      if (!pageInfo.endCursor || pageInfo.endCursor === cursor || page === pageLimit - 1) throw new Error();
      cursor = pageInfo.endCursor;
    } catch {
      errors.push(pulls.size ? 'Pull request history is partial. Refresh to retry.' : 'Pull requests unavailable. Check GitHub CLI sign-in and access.');
      break;
    }
  }
  const events = verified ? await activity : null;
  if (!events) errors.push('Push events unavailable.');
  const current = verified ? await queue : {};
  if (!current) errors.push('The open pull request queue is unavailable.');
  return { pullRequests: [...pulls.values()], pushes: events?.pushes ?? [], ...current, errors, pushUnavailable: !events,
    pushCutoff: events?.capped ? (events.oldest || Date.now()) : null };
}
