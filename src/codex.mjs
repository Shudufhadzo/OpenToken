import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import zlib from 'node:zlib';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { count, idFor, iso, repository, taskKey } from './events.mjs';

const counters = {
  input: 'input_tokens', cached: 'cached_input_tokens', cacheWrite: 'cache_write_input_tokens', output: 'output_tokens',
};
const linesOfInterest = /"(?:session_meta|turn_context|task_started|task_complete|turn_started|turn_complete|token_usage_record|token_count|turn_aborted|item_completed)"\s*[,}]/;

const elapsed = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

// Codex rolls older JSONL into Zstandard files. Skip irrelevant oversized
// messages before decoding them and keep memory bounded while streaming.
async function* sessionLines(path, size) {
  const compressed = path.endsWith('.zst');
  if (compressed && !zlib.createZstdDecompress) throw new Error('Zstandard support requires Node 22.15 or newer.');
  const file = createReadStream(path, { end: Math.max(0, size - 1), highWaterMark: 512 * 1024 });
  const stream = compressed ? zlib.createZstdDecompress({ chunkSize: 256 * 1024 }) : file;
  if (compressed) {
    file.on('error', error => stream.destroy(error));
    file.pipe(stream);
  }
  let fragments = [], length = 0;
  try {
    for await (const chunk of stream) {
      let start = 0;
      while (start < chunk.length) {
        const stop = chunk.indexOf(10, start);
        const part = chunk.subarray(start, stop < 0 ? chunk.length : stop);
        length += part.length;
        if (length <= 16 * 1024 * 1024) {
          if (stop < 0) fragments.push(part);
          else {
            const bytes = fragments.length ? Buffer.concat([...fragments, part], length) : part;
            const head = bytes.toString('utf8', 0, 512);
            if (linesOfInterest.test(head)) yield bytes.length <= 512 ? head : bytes.toString('utf8');
          }
        }
        if (stop < 0) break;
        start = stop + 1;
        fragments = [];
        length = 0;
      }
    }
    if (length && length <= 16 * 1024 * 1024) yield Buffer.concat(fragments, length).toString('utf8');
  } finally { file.destroy(); }
}

export async function parseCodex(lines, path = '', limits = []) {
  let meta = {};
  let turn = {};
  let previousTotal = {};
  const turns = new Map();
  const entries = [];
  for await (const line of lines) {
    if (!linesOfInterest.test(line.slice(0, 512))) continue;
    if (line.slice(0, 512).includes('"item_completed"') &&
      !/"(?:CommandExecution|McpToolCall|FileChange|ContextCompaction)"/.test(line.slice(0, 1024))) continue;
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
    if (row.type === 'event_msg' && p.type === 'item_completed') {
      const item = p.item;
      const kind = item?.type;
      if (!['CommandExecution', 'McpToolCall', 'FileChange', 'ContextCompaction'].includes(kind)) continue;
      // Only counts leave this parser. Never persist paths, patches, arguments or tool output.
      const ok = item.status === 'completed' && !(kind === 'CommandExecution' && item.exit_code != null && item.exit_code !== 0);
      if (kind !== 'ContextCompaction' && !['completed', 'failed'].includes(item.status)) continue;
      const files = kind === 'FileChange' && ok ? Object.keys(item.changes ?? {}).length : 0;
      entries.push({ ...props, type: 'action', kind, ok, files,
        id: `codex:action:${turnId}:${item.id || row.ordinal || at}` });
      continue;
    }
    if (row.type === 'event_msg' && ['task_complete', 'turn_complete', 'turn_aborted'].includes(p.type) && taskId && !isChild) {
      const interrupted = p.type === 'turn_aborted' || p.status?.match?.(/abort|fail|cancel|interrupt/i);
      entries.push({ ...props, type: interrupted ? 'interrupted' : 'completed', id: `codex:${interrupted ? 'stop' : 'done'}:${turnId}`,
        durationMs: elapsed(p.duration_ms), firstMs: elapsed(p.time_to_first_token_ms) });
      continue;
    }
    if (row.type === 'token_usage_record' && p.usage) {
      const values = Object.fromEntries(Object.entries(counters).map(([key, field]) => [key, count(p.usage[field])]));
      if (values.input + values.output) entries.push({
        ...props, ...values, reasoning: p.usage.reasoning_output_tokens == null
          ? null : Math.min(values.output, count(p.usage.reasoning_output_tokens)),
        type: 'usage', structured: true, id: `codex:response:${p.response_id || `${session}:${row.ordinal ?? row.timestamp}`}`,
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
  return async function readCodex(root, cutoff, engineer, now = Infinity, archiveRoot) {
    if (root !== previousRoot) cache.clear();
    previousRoot = root;
    const files = [];
    // Codex moves archived threads to a sibling directory. Read both in a
    // single pass so a move during a scan cannot double-count a response.
    const folders = archiveRoot && archiveRoot !== root ? [root, archiveRoot] : [root];
    while (folders.length) {
      const folder = folders.pop();
      let children;
      try { children = await readdir(folder, { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const child of children) {
        const path = join(folder, child.name);
        if (child.isDirectory()) folders.push(path);
        if (child.isFile() && /\.jsonl(?:\.zst)?$/.test(child.name)) files.push(path);
      }
    }
    const result = new Map();
    // Many thousands of responses can carry the same reset window. Only
    // first and last observations per exact deadline are used for coverage.
    const intervals = new Map();
    const strings = new Map();
    const fields = ['taskId', 'account', 'session', 'root', 'title', 'repository', 'branch', 'model', 'effort', 'kind'];
    let readFiles = 0;
    let skipped = 0;
    let compressedFiles = 0;
    let archivedFiles = 0;
    const read = async (path) => {
      try {
        const metadata = await stat(path);
        if (metadata.mtimeMs < cutoff) { cache.delete(path); return; }
        const version = `4:${metadata.mtimeMs}:${metadata.size}`;
        let entry = cache.get(path);
        if (entry?.version !== version || entry.engineer !== engineer) {
          const indexFile = indexDirectory && join(indexDirectory, `${idFor(path)}.json`);
          const stored = indexFile ? await readFile(indexFile, 'utf8').then(JSON.parse).catch(() => null) : null;
          let record = stored?.version === version && Array.isArray(stored.events) && Array.isArray(stored.limits) ? stored : null;
          if (!record) {
            const observations = [];
            const events = await parseCodex(sessionLines(path, metadata.size), path.replace(/\.zst$/, ''), observations);
            record = { version, events, limits: observations };
            if (indexFile) {
              const tmp = join(indexDirectory, `.${randomUUID()}.tmp`);
              await mkdir(indexDirectory, { recursive: true, mode: 0o700 })
                .then(() => writeFile(tmp, JSON.stringify(record), { mode: 0o600 }))
                .then(() => rename(tmp, indexFile)).catch(() => {});
            }
          }
          // Coalesce repeated project/session fields once, rather than copying
          // full event objects into new caches on every filter change.
          for (const event of record.events) {
            event.engineer = engineer;
            for (const field of fields) {
              const value = event[field];
              if (!value) continue;
              if (strings.has(value)) event[field] = strings.get(value);
              else strings.set(value, value);
            }
          }
          entry = { ...record, engineer };
          cache.set(path, entry);
        }
        readFiles++;
        if (path.endsWith('.zst')) compressedFiles++;
        if (archiveRoot && path.startsWith(join(archiveRoot, '/'))) archivedFiles++;
        for (const event of entry.events) {
          if (Date.parse(event.at) >= cutoff) result.set(event.id, event);
        }
        for (const observation of entry.limits) {
          if (observation.at < cutoff || observation.at > observation.end + 90_000 || observation.at > now) continue;
          const key = JSON.stringify([observation.account, observation.meter, observation.minutes, observation.end]);
          const pair = intervals.get(key);
          if (!pair) intervals.set(key, [observation, observation]);
          else if (observation.at < pair[0].at) pair[0] = observation;
          else if (observation.at >= pair[1].at) pair[1] = observation;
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
    const limits = [...intervals.values()].flatMap(([first, last]) => first.at === last.at ? [last] : [first, last]);
    return { events: [...result.values()], limits, readFiles, skipped, compressedFiles, archivedFiles };
  };
}
