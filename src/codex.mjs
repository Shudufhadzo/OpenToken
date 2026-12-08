import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { count, idFor, iso, repository, taskKey } from './events.mjs';

const counters = {
  input: 'input_tokens', cached: 'cached_input_tokens', cacheWrite: 'cache_write_input_tokens', output: 'output_tokens',
};
const linesOfInterest = /"(?:session_meta|turn_context|task_started|task_complete|turn_started|turn_complete|token_usage_record|token_count)"\s*[,}]/;

export async function parseCodex(lines, path = '', limits = []) {
  let meta = {};
  let turn = {};
  let previousTotal = {};
  const turns = new Map();
  const entries = [];
  for await (const line of lines) {
    if (!linesOfInterest.test(line.slice(0, 512))) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const p = row.payload ?? {};
    if (row.type === 'session_meta') {
      meta = p;
      continue;
    }
    if (row.type === 'turn_context' || (row.type === 'event_msg' && ['task_started', 'turn_started'].includes(p.type))) {
      turn = { ...(p.turn_id === turn.turn_id ? turn : {}), ...p };
      if (turn.turn_id) turns.set(turn.turn_id, turn);
      continue;
    }
    const at = iso(row.timestamp ?? p.completed_at);
    if (!at) continue;
    const context = turns.get(p.turn_id) ?? turn;
    const turnId = p.turn_id || context.turn_id || '';
    const root = p.root_turn_id || context.root_turn_id || '';
    const repo = repository(meta.git?.repository_url ?? meta.git?.remote_url ?? meta.git?.origin_url);
    const wdir = context.cwd || meta.cwd || '';
    const project = basename(wdir.replaceAll('\\', '/'));
    const session = meta.id || meta.session_id || idFor(path);
    const account = typeof meta.creator_account_id === 'string' && meta.creator_account_id ? idFor(meta.creator_account_id) : 'local';
    const isChild = !!meta.parent_thread_id || !!meta.source?.subagent;
    const taskId = isChild ? (root ? taskKey('Codex', root) : '') : turnId ? taskKey('Codex', turnId) : '';
    const props = {
      at, taskId, root, isChild, session, account, source: 'Codex',
      model: p.model || context.model || '', repository: repo, branch: meta.git?.branch || '',
      effort: context.effort || context.collaboration_mode?.settings?.reasoning_effort || '',
      title: project ? `Codex turn · ${project}` : 'Codex turn',
    };
    if (row.type === 'event_msg' && p.type === 'token_count' && p.rate_limits) {
      const rate = p.rate_limits;
      for (const window of [rate.primary, rate.secondary]) {
        const end = Number(window?.resets_at);
        const minutes = Number(window?.window_minutes);
        const used = window?.used_percent;
        if (!Number.isFinite(end) || end <= 0 || !Number.isInteger(minutes) || minutes <= 0
          || typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) continue;
        limits.push({ account, meter: rate.limit_id || 'codex', minutes, end: end * 1000, at: Date.parse(at), used });
      }
    }
    if (row.type === 'event_msg' && ['task_complete', 'turn_complete'].includes(p.type) && taskId && !isChild && !p.status?.match?.(/abort|fail|cancel|interrupt/i)) {
      entries.push({ ...props, type: 'completed', id: `codex:done:${turnId}` });
      continue;
    }
    if (row.type === 'token_usage_record' && p.usage) {
      const values = Object.fromEntries(Object.entries(counters).map(([key, field]) => [key, count(p.usage[field])]));
      if (values.input + values.output) entries.push({
        ...props, ...values, type: 'usage', structured: true, id: `codex:response:${p.response_id || `${session}:${row.ordinal ?? row.timestamp}`}`,
      });
      continue;
    }
    if (row.type !== 'event_msg' || p.type !== 'token_count' || !p.info) continue;
    const total = p.info.total_token_usage;
    const last = p.info.last_token_usage;
    const values = {};
    if (!total && !last) continue;
    for (const [key, field] of Object.entries(counters)) {
      const delta = count(total?.[field]) - count(previousTotal[field]);
      values[key] = total ? (delta >= 0 ? delta : count(last?.[field])) : count(last?.[field]);
    }
    if (total) previousTotal = total;
    if (values.input + values.output) entries.push({
      ...props, ...values, type: 'usage', structured: false, id: `codex:legacy:${session}:${row.ordinal ?? at}`,
    });
  }
  // Modern rollouts commonly emit a structured record and the legacy counter for the same response.
  const structured = new Set(entries.filter((event) => event.structured).map((event) => event.taskId || event.session));
  return entries.filter((event) => event.type !== 'usage' || event.structured || !structured.has(event.taskId || event.session));
}

export function createCodexReader(indexDirectory) {
  const cache = new Map();
  let previousRoot;
  return async function readCodex(root, cutoff, engineer) {
    if (root !== previousRoot) cache.clear();
    previousRoot = root;
    const files = [];
    const folders = [root];
    while (folders.length) {
      const folder = folders.pop();
      let children;
      try { children = await readdir(folder, { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const child of children) {
        const path = join(folder, child.name);
        if (child.isDirectory()) folders.push(path);
        if (child.isFile() && child.name.endsWith('.jsonl')) files.push(path);
      }
    }
    const result = new Map();
    const limits = new Map();
    let readFiles = 0;
    let skipped = 0;
    const read = async (path) => {
      try {
        const metadata = await stat(path);
        if (metadata.mtimeMs < cutoff) return;
        readFiles++;
        const version = `2:${metadata.mtimeMs}:${metadata.size}`;
        if (cache.get(path)?.version !== version) {
          const indexFile = indexDirectory && join(indexDirectory, `${idFor(path)}.json`);
          const stored = indexFile ? await readFile(indexFile, 'utf8').then(JSON.parse).catch(() => null) : null;
          let record = stored?.version === version && Array.isArray(stored.events) && Array.isArray(stored.limits) ? stored : null;
          if (!record) {
            const stream = createReadStream(path, { encoding: 'utf8', end: Math.max(0, metadata.size - 1), highWaterMark: 512 * 1024 });
            const lines = createInterface({ input: stream, crlfDelay: Infinity });
            const observations = [];
            const events = await parseCodex(lines, path, observations);
            record = { version, events, limits: observations };
            if (indexFile) {
              const tmp = join(indexDirectory, `.${randomUUID()}.tmp`);
              await mkdir(indexDirectory, { recursive: true, mode: 0o700 })
                .then(() => writeFile(tmp, JSON.stringify(record), { mode: 0o600 }))
                .then(() => rename(tmp, indexFile)).catch(() => {});
            }
          }
          cache.set(path, record);
        }
        for (const event of cache.get(path).events) {
          if (+new Date(event.at) >= cutoff) result.set(event.id, { ...event, engineer });
        }
        for (const observation of cache.get(path).limits) {
          if (observation.at < cutoff) continue;
          const key = JSON.stringify(observation);
          limits.set(key, observation);
        }
      } catch { skipped++; }
    };
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(files.length, 6) }, async () => {
      while (next < files.length) await read(files[next++]);
    }));
    const knownFiles = new Set(files);
    for (const [path, entry] of cache) {
      if (!knownFiles.has(path) || (!entry.events.length && !entry.limits.length)) cache.delete(path);
    }
    return { events: [...result.values()], limits: [...limits.values()], readFiles, skipped };
  };
}
