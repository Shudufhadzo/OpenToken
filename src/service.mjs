import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCodexReader } from './codex.mjs';
import { fromOtlp, idFor, normalizeEvent, repository, reviewOptions, text } from './events.mjs';
import { readGitHub } from './github.mjs';
import { summarize } from './metrics.mjs';

export const dataRoot = () => process.env.OPENTOKEN_HOME || join(homedir(), '.open-token');
const settingsDefaults = () => ({
  repositories: [], localEngineer: 'Local engineer', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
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

export function createService({ root = dataRoot(), clock = Date.now, github = readGitHub } = {}) {
  const readCodex = createCodexReader(join(root, 'codex-index'));
  const githubCache = new Map();
  const readSettings = async () => ({ ...settingsDefaults(), ...await getJson(join(root, 'settings.json'), {}) });
  const pendingLocal = new Map();

  async function configure(input) {
    const settings = await readSettings();
    const repos = Array.isArray(input.repositories) ? input.repositories.map(repository) : settings.repositories;
    if (repos.includes('') || repos.length > 12) throw new Error('Enter up to 12 GitHub repositories in owner/repo format.');
    const timezone = text(input.timezone, 80) || settings.timezone;
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }); } catch { throw new Error('Enter an IANA timezone such as Africa/Johannesburg.'); }
    const safe = { ...settings, timezone, repositories: [...new Set(repos)], localEngineer: text(input.localEngineer, 80) || settings.localEngineer };
    await putJson(root, 'settings.json', safe);
    return publicSettings(safe);
  }

  const publicSettings = ({ repositories, localEngineer, timezone }) => ({ repositories, localEngineer, timezone });

  async function collect(settings, now, days) {
    const reviews = (await readRecords(join(root, 'reviews'))).filter(Boolean);
    const history = settings.repositories.length && reviews.some((review) => review.prId) ? 91 : days + 1;
    const cutoff = now - history * 86_400_000;
    const local = readCodex(settings.codexRoot, cutoff, settings.localEngineer)
      .catch(() => ({ events: [], readFiles: 0, skipped: 0, error: 'Could not read the configured Codex sessions directory.' }));
    const [codex, imports] = await Promise.all([local, readRecords(join(root, 'imports'))]);
    const distinct = new Map([...codex.events, ...imports.flatMap((item) => item ?? [])].map((event) => [event.id, event]));
    return { codex, limits: codex.limits ?? [], events: [...distinct.values()], reviews: Object.fromEntries(reviews.map((review) => [review.id, review])) };
  }

  async function getGithub(settings, now, days, refresh) {
    const window = Math.max(days + 1, 14);
    const cutoff = now - window * 86_400_000;
    return Promise.all(settings.repositories.map(async (repo) => {
      const cached = githubCache.get(repo);
      if (cached?.window >= window && (!cached.complete || (!refresh && now - cached.at < 3 * 60_000))) return cached.promise;
      const entry = { at: now, window, complete: false };
      entry.promise = github(repo, cutoff).catch(() => ({ pullRequests: [], pushes: [], errors: ['GitHub sync failed.'] }))
        .then((result) => { entry.complete = true; return { repository: repo, ...result }; });
      githubCache.set(repo, entry);
      return entry.promise;
    }));
  }

  async function dashboard(options = {}) {
    const now = clock();
    const days = [7, 30, 90].includes(Number(options.days)) ? Number(options.days) : 7;
    const settings = await readSettings();
    const repo = repository(options.repo);
    const source = text(options.source, 60);
    const project = text(options.project, 500);
    if (!pendingLocal.has(days)) pendingLocal.set(days, collect(settings, now, days).finally(() => { pendingLocal.delete(days); }));
    const [local, githubData] = await Promise.all([pendingLocal.get(days), getGithub(settings, now, days, options.refresh === true)]);
    const pullRequests = githubData.flatMap((item) => item.pullRequests);
    const pushes = githubData.flatMap((item) => item.pushes);
    return {
      ...summarize({ ...local, pullRequests, pushes, settings, days, now, repo, source, project }),
      settings: publicSettings(settings), generatedAt: new Date(now).toISOString(),
      sourcesStatus: [
        { label: 'Codex', detail: local.codex.error || `${local.codex.readFiles} recent session files read${local.codex.skipped ? ` · ${local.codex.skipped} skipped` : ''}` },
        { label: 'IDE / OTLP imports', detail: `${local.events.filter((event) => !event.session).length} imported events` },
        ...githubData.map((item) => ({ label: item.repository, detail: item.errors.length ? item.errors.join(' ') : `${item.pullRequests.length} pull requests · ${item.pushes.length} pushes synced` })),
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
    return { saved: true };
  }

  async function ingest(document) {
    const rows = Array.isArray(document) ? document : document?.resourceSpans ? fromOtlp(document) : document?.events;
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('Provide usage or completion events, or OTLP JSON spans containing token usage.');
    if (rows.length > 50_000) throw new Error('Import up to 50,000 events per file.');
    const events = rows.map(normalizeEvent);
    const checksum = idFor(events.map((event) => event.id).sort().join('\n'));
    await putJson(join(root, 'imports'), `${checksum}.json`, events);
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
