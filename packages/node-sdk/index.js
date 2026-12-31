const PROJECT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;

export function createRasidClient(options = {}) {
  const {
    endpoint, projectToken, projectId, service, environment = 'production',
    flushIntervalMs = 10000, maxBatchSize = 100, fetchImpl = globalThis.fetch,
    onError = () => {}
  } = options;
  let target;
  try { target = new URL(endpoint); } catch { throw new Error('A valid RASID endpoint is required'); }
  if (!['http:','https:'].includes(target.protocol) || typeof projectToken !== 'string' || projectToken.length < 24 ||
      typeof projectId !== 'string' || !PROJECT_ID.test(projectId) || typeof service !== 'string' || !service.trim() || service.length > 128 ||
      typeof fetchImpl !== 'function' || typeof onError !== 'function') throw new Error('Invalid RASID client configuration');
  if (!Number.isInteger(maxBatchSize) || maxBatchSize < 1 || maxBatchSize > 100 ||
      !Number.isFinite(flushIntervalMs) || flushIntervalMs < 1000) throw new Error('Invalid RASID client limits');
  target.pathname = '/api/ingest';
  target.search = '';
  target.hash = '';

  const queue = [];
  let timer = null;
  let inFlight = null;
  let closed = false;
  let dropped = 0;

  function record(type, name, value, extra = {}) {
    if (closed) throw new Error('RASID client is closed');
    if (!['counter','gauge','histogram','error','availability'].includes(type) ||
        typeof name !== 'string' || !name.trim() || name.length > 128 ||
        typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid RASID metric');
    if (type === 'availability' && value !== 0 && value !== 1) throw new Error('Availability must be 0 or 1');
    if ((type === 'counter' || type === 'error') && value < 0) throw new Error('Counter values cannot be negative');
    const metric = { projectId, service: service.trim(), name: name.trim(), type, value, environment };
    if (typeof extra.unit === 'string' && extra.unit.length <= 32) metric.unit = extra.unit;
    if (Number.isFinite(extra.timestamp) && extra.timestamp >= 0) metric.timestamp = extra.timestamp;
    if (queue.length >= 1000) { queue.shift(); dropped++; }
    queue.push(metric);
    if (queue.length >= maxBatchSize) void flush().catch(onError);
    return metric;
  }

  async function flush() {
    if (inFlight) return inFlight;
    if (!queue.length) return { accepted: 0, dropped };
    const batch = queue.splice(0, maxBatchSize);
    inFlight = (async () => {
      try {
        const response = await fetchImpl(target, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + projectToken, 'content-type': 'application/json' },
          body: JSON.stringify({ metrics: batch }),
          signal: AbortSignal.timeout(5000)
        });
        if (!response.ok) throw new Error('RASID ingest rejected metrics with HTTP ' + response.status);
        return { accepted: batch.length, dropped };
      } catch (error) {
        queue.unshift(...batch);
        if (queue.length > 1000) { dropped += queue.length - 1000; queue.length = 1000; }
        throw error;
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function start() {
    if (timer || closed) return;
    timer = setInterval(() => { void flush().catch(onError); }, flushIntervalMs);
    timer.unref?.();
  }

  async function close() {
    if (closed) return;
    if (timer) clearInterval(timer);
    timer = null;
    await flush();
    closed = true;
  }

  return Object.freeze({
    record,
    counter: (name, value = 1, extra) => record('counter', name, value, extra),
    gauge: (name, value, extra) => record('gauge', name, value, extra),
    histogram: (name, milliseconds, extra) => record('histogram', name, milliseconds, { unit: 'ms', ...extra }),
    error: (name, count = 1, extra) => record('error', name, count, extra),
    availability: (name, isAvailable, extra) => { if (![true,false,0,1].includes(isAvailable)) throw new Error('Availability must be boolean or 0 or 1'); return record('availability', name, isAvailable === true || isAvailable === 1 ? 1 : 0, extra); },
    flush,
    start,
    close,
    get queued() { return queue.length; },
    get dropped() { return dropped; }
  });
}
