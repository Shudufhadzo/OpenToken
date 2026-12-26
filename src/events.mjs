import { createHash } from 'node:crypto';

export const idFor = (value) => createHash('sha256').update(value).digest('hex').slice(0, 32);
export const count = (value) => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
export const text = (value, limit = 180) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
export const repository = (value) => {
  const match = text(value).match(/^(?:(?:https?:\/\/|ssh:\/\/git@|git@)github\.com[/:])?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : '';
};
export const iso = (value) => {
  const date = typeof value === 'number' ? new Date(value < 1e12 ? value * 1000 : value) : new Date(value);
  return value != null && Number.isFinite(+date) ? date.toISOString() : '';
};
export const reviewOptions = ['useful', 'waste', 'unreviewed'];
export const taskKey = (source, externalTaskId) => `task:${idFor(`${source}:${externalTaskId}`)}`;

export function normalizeEvent(row) {
  const source = text(row?.source, 60);
  const id = text(row?.id);
  const at = iso(row?.at);
  const type = row?.type;
  if (!source || !id || !at || !['usage', 'completed'].includes(type)) throw new Error('Each event needs a source, id, ISO timestamp and a usage or completed type.');
  const event = {
    id: `${source}:${id}`, at, source, type, taskId: row.taskId ? taskKey(source, text(row.taskId)) : '',
    title: text(row.title), repository: repository(row.repository), project: text(row.project, 100), engineer: text(row.engineer, 80),
    branch: text(row.branch, 255), model: text(row.model, 100), effort: text(row.effort, 20).toLowerCase(),
  };
  if (type === 'completed' && !event.taskId) throw new Error('A completed event needs a taskId.');
  if (type === 'completed') {
    for (const key of ['durationMs', 'firstMs']) {
      if (row[key] == null) continue;
      if (!Number.isSafeInteger(row[key]) || row[key] < 0) throw new Error(`${key} must be a non-negative integer.`);
      event[key] = row[key];
    }
  }
  if (type === 'usage') {
    for (const key of ['input', 'cached', 'cacheWrite', 'output']) {
      if (row[key] != null && (!Number.isSafeInteger(row[key]) || row[key] < 0)) throw new Error(`${key} must be a non-negative integer.`);
      event[key] = count(row[key]);
    }
    if (event.cached + event.cacheWrite > event.input || !(event.input + event.output)) throw new Error('Usage needs input or output tokens. Cached and cache-write tokens must be included in input.');
    if (typeof row.cost === 'number' && Number.isFinite(row.cost) && row.cost >= 0) event.cost = row.cost;
  }
  return event;
}

export function fromOtlp(document) {
  const rows = [];
  for (const resource of document.resourceSpans ?? []) {
    for (const scope of resource.scopeSpans ?? []) {
      for (const span of scope.spans ?? []) {
        const attributes = Object.fromEntries((span.attributes ?? []).map(({ key, value }) => [key, value.stringValue ?? value.intValue ?? value.doubleValue]));
        const input = count(attributes['gen_ai.usage.input_tokens']);
        const output = count(attributes['gen_ai.usage.output_tokens']);
        const nanos = Number(span.endTimeUnixNano ?? span.startTimeUnixNano);
        if (!(input + output) || !span.spanId || !span.traceId || !Number.isFinite(nanos) || nanos <= 0) continue;
        rows.push({
          source: text(attributes['opentoken.source']) || 'OTLP', id: `${span.traceId}/${span.spanId}`,
          type: 'usage', at: new Date(nanos / 1e6).toISOString(), taskId: attributes['opentoken.task.id'],
          model: attributes['gen_ai.response.model'] ?? attributes['gen_ai.request.model'],
          effort: attributes['gen_ai.request.reasoning_effort'],
          engineer: attributes['opentoken.engineer'], repository: attributes['opentoken.repository'],
          input, output, cached: count(attributes['gen_ai.usage.cache_read.input_tokens']),
          cacheWrite: count(attributes['gen_ai.usage.cache_creation.input_tokens']),
        });
      }
    }
  }
  return rows;
}
