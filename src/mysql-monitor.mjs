const numeric = value => Number(value ?? 0);
const statusMap = rows => Object.fromEntries((rows || []).map(row => [String(row.Variable_name || row.variable_name || '').toLowerCase(), numeric(row.Value ?? row.value)]));

export async function collectMysqlMetrics(pool, options = {}) {
  const client = await pool.connect();
  try {
    const started = performance.now();
    await client.query('SELECT 1');
    const connectionMs = Number((performance.now() - started).toFixed(2));
    const db = (await client.query(`SELECT COALESCE(SUM(data_length + index_length),0) AS database_size_bytes,
      COUNT(*) AS table_count FROM information_schema.tables WHERE table_schema = DATABASE()`)).rows[0] || {};
    const status = statusMap((await client.query(`SHOW GLOBAL STATUS WHERE Variable_name IN
      ('Threads_connected','Threads_running','Slow_queries','Innodb_deadlocks','Com_commit','Com_rollback')`)).rows);
    const variables = (await client.query("SHOW GLOBAL VARIABLES LIKE 'max_connections'")).rows[0] || {};
    const maxConnections = numeric(variables.Value ?? variables.value);
    const activity = (await client.query(`SELECT COUNT(*) AS active_connections,
      COALESCE(MAX(TIME),0) * 1000 AS longest_active_query_ms
      FROM information_schema.PROCESSLIST
      WHERE DB = DATABASE() AND COMMAND <> 'Sleep' AND ID <> CONNECTION_ID()`)).rows[0] || {};
    const tables = (await client.query(`SELECT table_name, COALESCE(data_length + index_length,0) AS total_size_bytes,
      COALESCE(table_rows,0) AS estimated_rows
      FROM information_schema.tables WHERE table_schema = DATABASE()
      ORDER BY COALESCE(data_length + index_length,0) DESC LIMIT 10`)).rows || [];
    let waitingLocks = null;
    try {
      const locks = (await client.query('SELECT COUNT(*) AS waiting_locks FROM performance_schema.data_lock_waits')).rows[0];
      waitingLocks = numeric(locks?.waiting_locks);
    } catch {
      // This view is not available or not granted on every MySQL/MariaDB release.
    }
    const threshold = Math.min(60000, Math.max(100, Number(options.slowQueryThresholdMs) || 1000));
    let slowStats = null;
    try {
      const slow = (await client.query(`SELECT COUNT(*) AS slow_queries,
        COALESCE(MAX(MAX_TIMER_WAIT),0) / 1000000000 AS max_query_ms,
        COALESCE(MAX(AVG_TIMER_WAIT),0) / 1000000000 AS max_mean_query_ms
        FROM performance_schema.events_statements_summary_by_digest
        WHERE SCHEMA_NAME = DATABASE() AND MAX_TIMER_WAIT >= ?`, [threshold * 1000000000])).rows[0];
      slowStats = slow || null;
    } catch {
      // Performance Schema digest summaries are optional.
    }
    const activeConnections = numeric(activity.active_connections);
    const totalConnections = status.threads_connected;
    return {
      status: 'healthy',
      checkedAt: new Date().toISOString(),
      connectionMs,
      databaseSizeBytes: numeric(db.database_size_bytes),
      tableCount: numeric(db.table_count),
      largestTables: tables.map(row => ({schema:row.table_schema || null,name:row.table_name,sizeBytes:numeric(row.total_size_bytes),estimatedRows:numeric(row.estimated_rows)})),
      activeConnections,
      totalConnections,
      maxConnections,
      connectionUtilizationPercent: maxConnections ? Number((totalConnections / maxConnections * 100).toFixed(2)) : null,
      waitingConnections: null,
      runningThreads: status.threads_running,
      longestActiveQueryMs: numeric(activity.longest_active_query_ms),
      lockCount: waitingLocks,
      waitingLocks,
      transactions: status.com_commit + status.com_rollback,
      deadlocks: status.innodb_deadlocks,
      slowQueries: slowStats ? numeric(slowStats.slow_queries) : null,
      slowQueryMaxMs: slowStats ? numeric(slowStats.max_query_ms) : null,
      slowQueryMaxMeanMs: slowStats ? numeric(slowStats.max_mean_query_ms) : null,
      slowQueryThresholdMs: threshold,
      slowQueryNote: slowStats ? null : 'يتطلب Performance Schema وإتاحة ملخصات الاستعلامات؛ لم تُجمع نصوص الاستعلامات.'
    };
  } finally {
    client.release();
  }
}

export function createMysqlAdapter(createPool) {
  return {
    createPool(target) {
      const raw = createPool(target.connectionString, {connectionLimit:2,connectTimeout:5000,waitForConnections:true,queueLimit:2});
      return {
        async connect() {
          const connection = await raw.getConnection();
          return {
            async query(sql, params) {
              const [rows] = await connection.query(sql, params);
              return {rows:Array.isArray(rows) ? rows : [rows]};
            },
            release() { connection.release(); }
          };
        },
        end() { return raw.end(); }
      };
    },
    collect: collectMysqlMetrics
  };
}
