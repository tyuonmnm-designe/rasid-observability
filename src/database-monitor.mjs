import { URL } from 'node:url';

const IDENTIFIER = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const clampInterval = value => Math.min(300000, Math.max(15000, Number(value) || 30000));

export function validateDatabaseTargets(raw) {
  let targets;
  try { targets = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch { throw new Error('DATABASE_MONITORS must be valid JSON'); }
  if (!Array.isArray(targets)) throw new Error('DATABASE_MONITORS must be an array');
  if (targets.length > 50) throw new Error('At most 50 database monitors are allowed');
  const seen = new Set();
  return targets.map(item => {
    if (!item || typeof item !== 'object' || !IDENTIFIER.test(item.id || '') || seen.has(item.id)) {
      throw new Error('Each database monitor requires a unique valid id');
    }
    seen.add(item.id);
    if (!['postgresql'].includes(item.engine)) throw new Error('Only postgresql is enabled in this release');
    if (typeof item.connectionString !== 'string' || item.connectionString.length > 4096) {
      throw new Error('A valid server-side connectionString is required');
    }
    let parsed;
    try { parsed = new URL(item.connectionString); } catch { throw new Error('Invalid database connection URL'); }
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname || !parsed.pathname || parsed.pathname === '/') {
      throw new Error('Connection URL must target a PostgreSQL database');
    }
    return Object.freeze({
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 100) : item.id,
      engine: 'postgresql',
      connectionString: item.connectionString,
      intervalMs: clampInterval(item.intervalMs)
    });
  });
}

const numeric = value => Number(value ?? 0);
const safeError = error => {
  const message = String(error?.message || 'Database check failed');
  return message.replace(/(postgres(?:ql)?:\/\/)[^\s]+/gi, '$1[redacted]').slice(0, 240);
};

export async function collectPostgresMetrics(pool) {
  const client = await pool.connect();
  try {
    const started = performance.now();
    await client.query('SELECT 1');
    const connectionMs = Number((performance.now() - started).toFixed(2));
    const [db, activity, locks, stats] = await Promise.all([
      client.query('SELECT pg_database_size(current_database())::bigint AS database_size_bytes'),
      client.query(`SELECT count(*) FILTER (WHERE state = 'active')::int AS active_connections,
        count(*)::int AS total_connections,
        current_setting('max_connections')::int AS max_connections,
        count(*) FILTER (WHERE wait_event IS NOT NULL)::int AS waiting_connections,
        COALESCE(max(EXTRACT(EPOCH FROM (clock_timestamp() - query_start)) * 1000)
          FILTER (WHERE state = 'active' AND query_start IS NOT NULL), 0)::float AS longest_active_query_ms
        FROM pg_stat_activity WHERE datname = current_database()`),
      client.query(`SELECT count(*)::int AS lock_count,
        count(*) FILTER (WHERE NOT granted)::int AS waiting_locks
        FROM pg_locks WHERE pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())`),
      client.query(`SELECT COALESCE(sum(xact_commit + xact_rollback),0)::bigint AS transactions,
        COALESCE(sum(deadlocks),0)::bigint AS deadlocks
        FROM pg_stat_database WHERE datname = current_database()`)
    ]);
    const a = activity.rows[0] || {}, l = locks.rows[0] || {};
    const max = numeric(a.max_connections);
    return {
      status: 'healthy',
      checkedAt: new Date().toISOString(),
      connectionMs,
      databaseSizeBytes: numeric(db.rows[0]?.database_size_bytes),
      activeConnections: numeric(a.active_connections),
      totalConnections: numeric(a.total_connections),
      maxConnections: max,
      connectionUtilizationPercent: max ? Number((numeric(a.total_connections) / max * 100).toFixed(2)) : null,
      waitingConnections: numeric(a.waiting_connections),
      longestActiveQueryMs: Number(numeric(a.longest_active_query_ms).toFixed(2)),
      lockCount: numeric(l.lock_count),
      waitingLocks: numeric(l.waiting_locks),
      transactions: numeric(stats.rows[0]?.transactions),
      deadlocks: numeric(stats.rows[0]?.deadlocks),
      slowQueries: null,
      slowQueryNote: 'يتطلب سجل pg_stat_statements المفعّل؛ غير مفعل تلقائياً بواسطة راصد.'
    };
  } finally {
    client.release();
  }
}

export function createDatabaseMonitor(targets, PoolClass) {
  const entries = targets.map(target => ({
    config: target,
    pool: new PoolClass({ connectionString: target.connectionString, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000, statement_timeout: 5000 }),
    current: { status: 'unknown', checkedAt: null },
    history: [],
    timer: null,
    previousStatus: 'unknown'
  }));
  async function check(entry) {
    try {
      const metrics = await collectPostgresMetrics(entry.pool);
      entry.current = metrics;
      if (entry.previousStatus === 'disconnected') {
        entry.history.push({ type: 'recovered', at: metrics.checkedAt });
      }
      entry.previousStatus = 'healthy';
      entry.history.push({ type: 'sample', at: metrics.checkedAt, metrics });
    } catch (error) {
      const at = new Date().toISOString();
      entry.current = { status: 'disconnected', checkedAt: at, error: safeError(error) };
      if (entry.previousStatus !== 'disconnected') entry.history.push({ type: 'disconnected', at, error: entry.current.error });
      entry.previousStatus = 'disconnected';
    }
    if (entry.history.length > 500) entry.history.splice(0, entry.history.length - 500);
  }
  return {
    async start() {
      for (const entry of entries) {
        await check(entry);
        entry.timer = setInterval(() => { check(entry).catch(() => {}); }, entry.config.intervalMs);
        entry.timer.unref?.();
      }
    },
    list() {
      return entries.map(e => ({ id: e.config.id, name: e.config.name, engine: e.config.engine, ...e.current }));
    },
    async checkNow(id) {
      const entry = entries.find(x => x.config.id === id);
      if (!entry) return null;
      await check(entry);
      return this.get(id);
    },
    get(id) {
      const e = entries.find(x => x.config.id === id);
      return e ? { id: e.config.id, name: e.config.name, engine: e.config.engine, ...e.current, history: e.history } : null;
    },
    async close() {
      for (const e of entries) { if (e.timer) clearInterval(e.timer); await e.pool.end(); }
    }
  };
}
