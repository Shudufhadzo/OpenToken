import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCodexReader } from './codex.mjs';
import { readAccount, withLocalLimits, withTokenUsage } from './account.mjs';
import { fromOtlp, idFor, normalizeEvent, repository, reviewOptions, text } from './events.mjs';
import { readGitHub, readAccountActivity, signedInAccount } from './github.mjs';
import { summarize } from './metrics.mjs';

export const dataRoot = () => process.env.OPENTOKEN_HOME || join(homedir(), '.open-token');
const settingsDefaults = () => ({
  repositories: [], localEngineer: 'You', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  codexRoot: process.env.CODEX_HOME ? join(process.env.CODEX_HOME, 'sessions') : join(homedir(), '.codex', 'sessions'),
});

async function getJson(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

async function putJson(directory, name, value) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const tmp = join(directory, `.${randomUUID()}.tmp`);
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(tmp, join(directory, name));
}

async function readRecords(directory) {
  let files;
  try { files = await readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return Promise.all(files.filter((name) => name.endsWith('.json')).map((name) => getJson(join(directory, name), null)));
}

export function createService({ root = dataRoot(), clock = Date.now, github = readGitHub, accountActivity = readAccountActivity,
  identify = signedInAccount, accountReader = !process.env.OPENTOKEN_HOME && root === dataRoot() ? readAccount : null } = {}) {
  const readCodex = createCodexReader(join(root, 'codex-index'));
  const githubCache = new Map();
  const rawSettings = async () => ({ ...settingsDefaults(), ...await getJson(join(root, 'settings.json'), {}) });
  const effective = (settings) => ({
    ...settings,
    // Preserve older repository choices on disk without mixing other authors
    // into a linked account or silently resuming them after disconnect.
    repositories: Object.hasOwn(settings, 'githubAccount') ? [] : settings.repositories,
    localEngineer: settings.githubAccount?.login || (settings.localEngineer === 'Local engineer' ? 'You' : settings.localEngineer),
  });
  const readSettings = async () => effective(await rawSettings());
  const pendingLocal = new Map();
  let accountCache;
  function getAccount(now, refresh) {
    if (accountCache && (!accountCache.ready || (!refresh && now - accountCache.at < 60_000))) return accountCache.promise;
    const entry = { at: now, ready: false };
    entry.promise = Promise.resolve().then(() => accountReader()).catch(() => null)
      .finally(() => { entry.ready = true; });
    accountCache = entry;
    return entry.promise;
  }
  let recent, expiry, revision = 0;
  function invalidate() {
    clearTimeout(expiry);
    revision++;
    recent = undefined;
    pendingLocal.clear();
  }

  async function configure(input) {
    const settings = await rawSettings();
    const repos = Array.isArray(input.repositories) ? input.repositories.map(repository) : settings.repositories;
    if (repos.includes('') || repos.length > 12) throw new Error('Enter up to 12 GitHub repositories in owner/repo format.');
    const timezone = text(input.timezone, 80) || settings.timezone;
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw new Error('Enter an IANA timezone such as Africa/Johannesburg.'); }
    const safe = { ...settings, timezone, repositories: [...new Set(repos)], localEngineer: text(input.localEngineer, 80) || settings.localEngineer };
    if (input.github === 'connect') safe.githubAccount = await identify();
    if (input.github === 'disconnect') safe.githubAccount = null;
    await putJson(root, 'settings.json', safe);
    invalidate();
    githubCache.clear();
    return publicSettings(effective(safe));
  }

  const publicSettings = ({ repositories, localEngineer, timezone, githubAccount }) =>
    ({ repositories, localEngineer, timezone, githubLogin: githubAccount?.login ?? '' });

  async function collect(settings, now, days) {
    const reviews = (await readRecords(join(root, 'reviews'))).filter(Boolean);
    const history = (settings.githubAccount || settings.repositories.length) && reviews.some((review) => review.prId) ? 91 : Math.max(8, days + 1);
    const cutoff = now - history * 86_400_000;
    const archive = settings.includeArchived !== false && settings.codexRoot === settingsDefaults().codexRoot
      ? join(settings.codexRoot, '..', 'archived_sessions') : undefined;
    const local = readCodex(settings.codexRoot, cutoff, settings.localEngineer, now, archive)
      .catch(() => ({ events: [], readFiles: 0, skipped: 0, error: 'Could not read the configured Codex sessions directory.' }));
    const [codex, imports] = await Promise.all([local, readRecords(join(root, 'imports'))]);
    const distinct = imports.length ? new Map() : null;
    if (distinct) for (const event of codex.events) distinct.set(event.id, event);
    const aliases = new Set(['local engineer', 'local user', 'you', settings.localEngineer.toLowerCase()]);
    for (const batch of imports) for (const event of batch ?? []) {
      const local = settings.githubAccount && aliases.has(event.engineer?.toLowerCase());
      distinct.set(event.id, local ? { ...event, engineer: settings.localEngineer } : event);
    }
    return { codex, limits: codex.limits ?? [], events: distinct ? [...distinct.values()] : codex.events,
      reviews: Object.fromEntries(reviews.map((review) => [review.id, review])) };
  }

  async function getGithub(settings, now, days, refresh) {
    const window = Math.max(days + 1, 14);
    const cutoff = now - window * 86_400_000;
    const account = settings.githubAccount;
    const targets = account ? [`@${account.login}`] : settings.repositories;
    return Promise.all(targets.map(async (repo) => {
      const cached = githubCache.get(repo);
      if (cached?.window >= window && (!cached.complete || (!refresh && now - cached.at < 3 * 60_000))) return cached.promise;
      const entry = { at: now, window, complete: false };
      entry.promise = (account ? accountActivity(account, cutoff) : github(repo, cutoff))
        .catch(() => ({ pullRequests: [], pushes: [], pushUnavailable: true, errors: ['GitHub sync failed.'] }))
        .then((result) => { entry.complete = true; return { repository: repo, ...result }; });
      githubCache.set(repo, entry);
      return entry.promise;
    }));
  }

  async function dashboard(options = {}) {
    const now = clock();
    const days = [1, 7, 30, 90].includes(Number(options.days)) ? Number(options.days) : 7;
    const settings = await readSettings();
    const repo = repository(options.repo);
    const source = text(options.source, 60);
    const project = text(options.project, 500);
    const engineer = text(options.engineer, 80);
    const key = JSON.stringify([Math.max(7, days), settings.localEngineer, settings.codexRoot, settings.includeArchived, settings.githubAccount?.id, settings.repositories]);
    const reuse = options.reuse === true && !options.refresh && recent?.key === key && now - recent.at < 30_000;
    if (!reuse && !pendingLocal.has(key)) {
      const generation = revision;
      const collecting = collect(settings, now, days).then(result => {
        if (generation === revision) {
          recent = { key, at: now, result };
          clearTimeout(expiry);
          expiry = setTimeout(() => { recent = undefined; }, 30_000);
          expiry.unref();
        }
        return result;
      }).finally(() => { if (generation === revision) pendingLocal.delete(key); });
      pendingLocal.set(key, collecting);
    }
    const useAccount = !!accountReader && settings.codexRoot === settingsDefaults().codexRoot;
    const account = useAccount ? getAccount(now, options.refresh === true) : Promise.resolve(null);
    const sync = getGithub(settings, now, days, options.refresh === true);
    const local = await (reuse ? recent.result : pendingLocal.get(key));
    // Give slow accounts a local first paint. The follow-up joins this same sync.
    const pending = Symbol('pending');
    const preview = (p, fallback) => options.preview ? Promise.race([p, new Promise(resolve => setImmediate(() => resolve(fallback)))]) : p;
    const [rows, result] = await Promise.all([preview(sync, null), preview(account, pending)]);
    const accountPending = result === pending;
    const profile = accountPending ? null : result;
    const githubData = rows ?? [];
    const pullRequests = githubData.flatMap((item) => item.pullRequests);
    const pushes = githubData.flatMap((item) => item.pushes);
    const selection = summarize({ ...local, pullRequests, pushes, settings, days, now, repo, source, project, engineer,
      openPulls: githubData[0]?.openPulls, openCount: githubData[0]?.openCount, contributions: githubData[0]?.contributions });
    const accountScope = useAccount && !project && !repo && !engineer && (!source || source === 'Codex');
    const summary = withTokenUsage(selection, { account: profile, accountScope, pending: accountPending, events: local.codex.events, now });
    if (useAccount && !summary.sourceOptions.includes('Codex')) summary.sourceOptions = ['Codex', ...summary.sourceOptions].sort();
    const accountData = withLocalLimits(profile, local.limits, now);
    const pushFeeds = settings.githubAccount ? githubData : githubData.filter(item =>
      (!repo || repo === item.repository) && (!project || project === `repo:${item.repository}`));
    const pushUnavailable = pushFeeds.length > 0 && pushFeeds.every(item => item.pushUnavailable);
    const pushPartial = item => item.pushUnavailable || !!settings.githubAccount && (days > 30 || (item.pushCutoff &&
      new Date(item.pushCutoff).toLocaleDateString('en-CA', { timeZone: settings.timezone }) >= summary.dates[0]));
    return {
      ...summary,
      account: accountData,
      accountPending,
      githubPending: rows === null,
      githubPartial: githubData.some(item => item.errors.length > 0),
      githubPushUnavailable: pushUnavailable,
      githubPushPartial: !pushUnavailable && pushFeeds.some(pushPartial),
      settings: publicSettings(settings), generatedAt: new Date(now).toISOString(),
      sourcesStatus: [
        { label: 'Codex', detail: local.codex.error || [
          `${local.codex.readFiles} session files`, `${local.codex.compressedFiles} compressed`,
          local.codex.archivedFiles && `${local.codex.archivedFiles} archived`, local.codex.skipped && `${local.codex.skipped} skipped`,
        ].filter(Boolean).join(' · ') },
        { label: 'Codex account', detail: accountPending ? 'Syncing…' : !useAccount ? 'Local profile'
          : [accountData.live && 'Current limits', accountData.daily.length ? 'History through ' + accountData.daily.at(-1).date
            : 'Daily history unavailable'].filter(Boolean).join(' · ') },
        { label: 'IDE / OTLP imports', detail: `${local.events.filter((event) => !event.session).length} imported events` },
        ...githubData.map((item) => ({ label: item.repository, detail: item.errors.length ? item.errors.join(' ') :
          `${item.pullRequests.length} PRs · ${item.pushes.length} pushes before filters${pushPartial(item) ? ' · Push history limited' : ''}` })),
      ],
    };
  }

  async function review(input) {
    const id = text(input.id);
    if (!/^task:[a-f0-9]{32}$/.test(id) || !reviewOptions.includes(input.category)) throw new Error('Pick a task and a valid review assessment.');
    const prId = text(input.prId);
    if (prId && !/^github:[\w.-]+\/[\w.-]+#\d+$/.test(prId)) throw new Error('Choose a synced pull request.');
    const entry = { id, category: input.category, title: text(input.title), prId };
    await putJson(join(root, 'reviews'), `${idFor(id)}.json`, entry);
    invalidate();
    return { saved: true };
  }

  async function ingest(document) {
    const rows = Array.isArray(document) ? document : document?.resourceSpans ? fromOtlp(document) : document?.events;
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('Provide usage or completion events, or OTLP JSON spans containing token usage.');
    if (rows.length > 50_000) throw new Error('Import up to 50,000 events per file.');
    const events = rows.map(normalizeEvent);
    const checksum = idFor(events.map((event) => event.id).sort().join('\n'));
    await putJson(join(root, 'imports'), `${checksum}.json`, events);
    invalidate();
    return { imported: events.length };
  }

  return { dashboard, configure, review, ingest, readSettings };
}

export async function dispatch(service, action, payload = {}) {
  if (action === 'snapshot') return service.dashboard(payload);
  if (action === 'configure') return service.configure(payload);
  if (action === 'review') return service.review(payload);
  throw new Error('Unknown OpenToken action.');
}
