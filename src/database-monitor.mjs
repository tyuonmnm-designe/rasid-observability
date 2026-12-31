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
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !IDENTIFIER.test(item.id) || seen.has(item.id)) {
      throw new Error('Each database monitor requires a unique valid id');
    }
    seen.add(item.id);
    if (!['postgresql','mysql','mariadb','mongodb'].includes(item.engine)) throw new Error('Unsupported database engine');
    if (typeof item.connectionString !== 'string' || item.connectionString.length > 4096) {
      throw new Error('A valid server-side connectionString is required');
    }
    let parsed;
    try { parsed = new URL(item.connectionString); } catch { throw new Error('Invalid database connection URL'); }
    const allowedProtocols = item.engine === 'postgresql' ? ['postgres:','postgresql:'] : item.engine === 'mongodb' ? ['mongodb:','mongodb+srv:'] : ['mysql:'];
    if (!allowedProtocols.includes(parsed.protocol) || !parsed.hostname || !parsed.pathname || parsed.pathname === '/') {
      throw new Error('Connection URL does not match the selected database engine');
    }
    if ((item.projectId === undefined) !== (item.organizationId === undefined) ||
        (item.projectId !== undefined && (!IDENTIFIER.test(item.projectId) || !IDENTIFIER.test(item.organizationId)))) {
      throw new Error('Database monitor projectId and organizationId must both be valid identifiers when scoped');
    }
    return Object.freeze({
      id: item.id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 100) : item.id,
      engine: item.engine,
      connectionString: item.connectionString,
      intervalMs: clampInterval(item.intervalMs),
      slowQueryThresholdMs: Math.min(60000, Math.max(100, Number(item.slowQueryThresholdMs) || 1000)),
      connectionAlertPercent: Math.min(99, Math.max(50, Number(item.connectionAlertPercent) || 85)),
      longQueryAlertMs: Math.min(300000, Math.max(1000, Number(item.longQueryAlertMs) || 10000)),
      storageGrowthAlertBytesPerHour: Math.min(1e15, Math.max(0, Number(item.storageGrowthAlertBytesPerHour) || 0)),
      projectId: item.projectId,
      organizationId: item.organizationId
    });
  });
}

const numeric = value => Number(value ?? 0);
const safeError = error => {
  const message = String(error?.message || 'Database check failed');
  return message.replace(/((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?):\/\/)[^\s]+/gi, '$1[redacted]').slice(0, 240);
};

export async function collectPostgresMetrics(pool, options = {}) {
  const client = await pool.connect();
  try {
    const started = performance.now();
    await client.query('SELECT 1');
    const connectionMs = Number((performance.now() - started).toFixed(2));
    const [db, activity, locks, stats, tables] = await Promise.all([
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
        FROM pg_stat_database WHERE datname = current_database()`),
      client.query(`SELECT schemaname, relname AS table_name,
        pg_total_relation_size(format('%I.%I', schemaname, relname)::regclass)::bigint AS total_size_bytes,
        n_live_tup::bigint AS estimated_rows
        FROM pg_stat_user_tables
        ORDER BY pg_total_relation_size(format('%I.%I', schemaname, relname)::regclass) DESC
        LIMIT 10`)
    ]);
    const threshold = Math.min(60000, Math.max(100, Number(options.slowQueryThresholdMs) || 1000));
    let slowQueryStats = null;
    try {
      const slow = await client.query(`SELECT count(*) FILTER (WHERE max_exec_time >= $1)::int AS slow_queries,
        COALESCE(max(max_exec_time),0)::float AS max_query_ms,
        COALESCE(max(mean_exec_time),0)::float AS max_mean_query_ms
        FROM pg_stat_statements
        WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())`, [threshold]);
      slowQueryStats = slow.rows[0] || null;
    } catch {
      // pg_stat_statements is optional and may be unavailable or not granted.
    }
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
      tableCount: (tables.rows || []).length,
      largestTables: (tables.rows || []).map(row => ({schema:row.schemaname, name:row.table_name, sizeBytes:numeric(row.total_size_bytes), estimatedRows:numeric(row.estimated_rows)})),
      slowQueries: slowQueryStats ? numeric(slowQueryStats.slow_queries) : null,
      slowQueryMaxMs: slowQueryStats ? numeric(slowQueryStats.max_query_ms) : null,
      slowQueryMaxMeanMs: slowQueryStats ? numeric(slowQueryStats.max_mean_query_ms) : null,
      slowQueryThresholdMs: threshold,
      slowQueryNote: slowQueryStats ? null : 'يتطلب تفعيل pg_stat_statements ومنح صلاحية قراءته؛ لم تُجمع نصوص الاستعلامات.'
    };
  } finally {
    client.release();
  }
}

export function createDatabaseWebhookNotifier(rawUrl, fetchImpl = fetch, options = {}) {
  let target;
  try { target = new URL(rawUrl); } catch { throw new Error('DATABASE_ALERT_WEBHOOK_URL must be a valid HTTPS URL'); }
  if (target.protocol !== 'https:' || target.username || target.password) throw new Error('Database alert webhook must use HTTPS without embedded credentials');
  const retries = Math.min(5, Math.max(0, Number(options.retries ?? 2)));
  const baseDelayMs = Math.min(5000, Math.max(0, Number(options.baseDelayMs ?? 250)));
  return async event => {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const response = await fetchImpl(target, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ source: 'RASID Observability', ...event }),
          signal: AbortSignal.timeout(4000)
        });
        if (response.ok) return;
        if (attempt === retries || (response.status < 500 && response.status !== 429)) {
          throw new Error('Database alert webhook delivery failed');
        }
      } catch (error) {
        if (attempt === retries || error?.message === 'Database alert webhook delivery failed') throw new Error('Database alert webhook delivery failed');
      }
      if (baseDelayMs) await new Promise(resolve => setTimeout(resolve, Math.min(5000, baseDelayMs * (2 ** attempt))));
    }
  };
}

export function createDatabaseMonitor(targets, PoolClass, historyStore = null, notifier = null) {
  const entries = targets.map(target => {
    const adapter = typeof PoolClass === 'function'
      ? { createPool: config => new PoolClass({ connectionString: config.connectionString, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000, statement_timeout: 5000 }), collect: collectPostgresMetrics }
      : PoolClass[target.engine];
    if (!adapter) throw new Error('No database adapter configured for ' + target.engine);
    return {
    config: target,
    adapter,
    pool: adapter.createPool(target),
    current: { status: 'unknown', checkedAt: null },
    history: [],
    timer: null,
    previousStatus: 'unknown',
    activeAlerts: new Map(),
    notificationStatus: notifier ? 'configured' : 'disabled',
    inFlight: false
  }; });
  async function record(entry, event) {
    entry.history.push(event);
    if (notifier && ['alert','resolved','disconnected','recovered'].includes(event.type)) {
      try { await notifier({databaseId:entry.config.id,databaseName:entry.config.name,...event}); entry.notificationStatus = 'delivered'; }
      catch { entry.notificationStatus = 'delivery_failed'; }
    }
  }
  async function check(entry) {
    if (entry.inFlight) return;
    entry.inFlight = true;
    try {
      const metrics = await entry.adapter.collect(entry.pool, entry.config);
      const detected = [];
      const previousSample = [...entry.history].reverse().find(event => event.type === 'sample' && Number.isFinite(event.metrics?.databaseSizeBytes));
      if (previousSample) {
        const elapsedMs = Math.max(1, Date.parse(metrics.checkedAt) - Date.parse(previousSample.at));
        const delta = metrics.databaseSizeBytes - previousSample.metrics.databaseSizeBytes;
        metrics.databaseSizeDeltaBytes = delta;
        metrics.databaseSizeGrowthBytesPerHour = Number((delta * 3600000 / elapsedMs).toFixed(2));
        metrics.databaseSizeGrowthPercent = previousSample.metrics.databaseSizeBytes > 0
          ? Number((delta / previousSample.metrics.databaseSizeBytes * 100).toFixed(3)) : null;
      } else {
        metrics.databaseSizeDeltaBytes = null;
        metrics.databaseSizeGrowthBytesPerHour = null;
        metrics.databaseSizeGrowthPercent = null;
      }
      if (metrics.connectionUtilizationPercent !== null && metrics.connectionUtilizationPercent >= entry.config.connectionAlertPercent) detected.push({code:'CONNECTIONS_HIGH',message:'استهلاك الاتصالات تجاوز الحد المحدد'});
      if (metrics.waitingLocks > 0) detected.push({code:'LOCK_WAIT',message:'توجد أقفال بانتظار التحرير'});
      if (metrics.slowQueries !== null && metrics.slowQueries > 0) detected.push({code:'SLOW_QUERIES',message:'تم رصد استعلامات بطيئة'});
      if (metrics.longestActiveQueryMs >= entry.config.longQueryAlertMs) detected.push({code:'LONG_RUNNING_QUERY',message:'يوجد استعلام نشط تجاوز الزمن المحدد'});
      if (entry.config.storageGrowthAlertBytesPerHour > 0 && metrics.databaseSizeGrowthBytesPerHour !== null && metrics.databaseSizeGrowthBytesPerHour >= entry.config.storageGrowthAlertBytesPerHour) detected.push({code:'STORAGE_GROWTH_HIGH',message:'معدل نمو مساحة قاعدة البيانات تجاوز الحد المحدد'});
      const nextCodes = new Set(detected.map(x=>x.code));
      for (const alert of detected) {
        if (!entry.activeAlerts.has(alert.code)) await record(entry,{type:'alert',code:alert.code,message:alert.message,at:metrics.checkedAt});
        entry.activeAlerts.set(alert.code,{...alert,at:metrics.checkedAt});
      }
      for (const [code,alert] of entry.activeAlerts) {
        if (!nextCodes.has(code)) { await record(entry,{type:'resolved',code,message:alert.message,at:metrics.checkedAt}); entry.activeAlerts.delete(code); }
      }
      if (entry.previousStatus === 'disconnected') {
        await record(entry,{ type: 'recovered', at: metrics.checkedAt });
        entry.activeAlerts.delete('DATABASE_DISCONNECTED');
      }
      entry.previousStatus = 'healthy';
      metrics.activeAlerts = [...entry.activeAlerts.values()];
      metrics.notificationStatus = entry.notificationStatus;
      entry.current = metrics;
      entry.history.push({ type: 'sample', at: metrics.checkedAt, metrics });
    } catch (error) {
      const at = new Date().toISOString();
      entry.current = { status: 'disconnected', checkedAt: at, error: safeError(error) };
      if (entry.previousStatus !== 'disconnected') await record(entry,{ type: 'disconnected', at, error: entry.current.error });
      entry.activeAlerts.set('DATABASE_DISCONNECTED',{code:'DATABASE_DISCONNECTED',message:'تعذر الاتصال بقاعدة البيانات',at});
      entry.current.activeAlerts=[...entry.activeAlerts.values()];
      entry.current.notificationStatus=entry.notificationStatus;
      entry.previousStatus = 'disconnected';
    }
    if (entry.history.length > 500) entry.history.splice(0, entry.history.length - 500);
    if (historyStore) {
      try { await historyStore.save(Object.fromEntries(entries.map(item => [item.config.id, item.history]))); }
      catch { entry.current.historyPersistenceError = 'تعذر حفظ السجل التاريخي على القرص'; }
    }
    entry.inFlight = false;
  }
  return {
    async start() {
      if (historyStore) {
        const restored = await historyStore.load();
        for (const entry of entries) entry.history = Array.isArray(restored[entry.config.id]) ? restored[entry.config.id].slice(-500) : [];
      }
      for (const entry of entries) {
        await check(entry);
        entry.timer = setInterval(() => { check(entry).catch(() => {}); }, entry.config.intervalMs);
        entry.timer.unref?.();
      }
    },
    list() {
      return entries.map(e => ({ id: e.config.id, name: e.config.name, engine: e.config.engine, projectId: e.config.projectId ?? null, organizationId: e.config.organizationId ?? null, historyCount: e.history.length, ...e.current }));
    },
    async checkNow(id) {
      const entry = entries.find(x => x.config.id === id);
      if (!entry) return null;
      await check(entry);
      return this.get(id);
    },
    get(id) {
      const e = entries.find(x => x.config.id === id);
      return e ? { id: e.config.id, name: e.config.name, engine: e.config.engine, projectId: e.config.projectId ?? null, organizationId: e.config.organizationId ?? null, historyCount: e.history.length, ...e.current, history: e.history } : null;
    },
    async close() {
      for (const e of entries) { if (e.timer) clearInterval(e.timer); if (typeof e.pool.end === 'function') await e.pool.end(); else if (typeof e.pool.close === 'function') await e.pool.close(); }
    }
  };
}
