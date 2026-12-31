const numeric = value => Number(value ?? 0);

export async function collectMongoMetrics(client, options = {}) {
  await client.connect();
  const database = client.db();
  const started = performance.now();
  await database.command({ping:1});
  const connectionMs = Number((performance.now()-started).toFixed(2));
  const stats = await database.command({dbStats:1,scale:1});
  let server = null;
  try { server = await client.db('admin').command({serverStatus:1}); } catch {
    // Cluster monitoring privileges are optional; database health and storage still work.
  }
  const connections = server?.connections || {};
  const queue = server?.globalLock?.currentQueue || {};
  const readLatency = server?.opLatencies?.reads || {};
  const writeLatency = server?.opLatencies?.writes || {};
  const threshold = Math.min(60000,Math.max(100,Number(options.slowQueryThresholdMs)||1000));
  let slowQueries = null;
  try {
    slowQueries = await database.collection('system.profile').countDocuments({millis:{$gte:threshold}});
  } catch {
    // The profiler collection exists only when profiling is enabled and readable.
  }
  let collections = [];
  try {
    const rows = await database.aggregate([
      {$collStats:{storageStats:{}}},
      {$project:{ns:1,sizeBytes:{$add:['$storageStats.storageSize','$storageStats.totalIndexSize']},estimatedRows:'$storageStats.count'}},
      {$sort:{sizeBytes:-1}},
      {$limit:10}
    ]).toArray();
    collections = rows.map(row=>({name:String(row.ns || '').split('.').slice(1).join('.'),sizeBytes:numeric(row.sizeBytes),estimatedRows:numeric(row.estimatedRows)}));
  } catch {
    try {
      const names = await database.listCollections({}, {nameOnly:true}).toArray();
      const sized = [];
      for (const item of names.slice(0,10)) {
        try {
          const c = await database.command({collStats:item.name,scale:1});
          sized.push({name:item.name,sizeBytes:numeric(c.storageSize)+numeric(c.totalIndexSize),estimatedRows:numeric(c.count)});
        } catch {}
      }
      collections = sized.sort((a,b)=>b.sizeBytes-a.sizeBytes).slice(0,10);
    } catch {}
  }
  const current = numeric(connections.current);
  const available = numeric(connections.available);
  const activeOperations = numeric(server?.globalLock?.activeClients?.total);
  const maxConnections = current + available;
  const readOps = numeric(readLatency.ops), writeOps = numeric(writeLatency.ops);
  const latencyOps = readOps + writeOps;
  const latencyTotalMs = (numeric(readLatency.latency) + numeric(writeLatency.latency)) / 1000;
  return {
    status:'healthy',
    checkedAt:new Date().toISOString(),
    connectionMs,
    databaseSizeBytes:numeric(stats.storageSize)+numeric(stats.indexSize),
    dataSizeBytes:numeric(stats.dataSize),
    indexSizeBytes:numeric(stats.indexSize),
    tableCount:numeric(stats.collections),
    largestTables:collections.map(item=>({schema:null,name:item.name,sizeBytes:item.sizeBytes,estimatedRows:item.estimatedRows})),
    activeConnections:current,
    totalConnections:current,
    maxConnections:maxConnections || null,
    connectionUtilizationPercent:maxConnections?Number((current/maxConnections*100).toFixed(2)):null,
    waitingConnections:numeric(queue.total),
    runningThreads:activeOperations,
    longestActiveQueryMs:null,
    lockCount:numeric(queue.total),
    waitingLocks:numeric(queue.total),
    transactions:numeric(server?.transactions?.total),
    deadlocks:null,
    slowQueries,
    slowQueryMaxMs:null,
    slowQueryMaxMeanMs:null,
    slowQueryThresholdMs:threshold,
    averageOperationLatencyMs:latencyOps?Number((latencyTotalMs/latencyOps).toFixed(3)):null,
    slowQueryNote:slowQueries===null?'يتطلب تفعيل MongoDB profiler ومنح صلاحية قراءة system.profile؛ لا يجمع راصد نصوص الأوامر.':null
  };
}

export function createMongoAdapter(MongoClient) {
  return {
    createPool(target) {
      return new MongoClient(target.connectionString,{serverSelectionTimeoutMS:5000,maxPoolSize:2,minPoolSize:0});
    },
    collect: collectMongoMetrics
  };
}
