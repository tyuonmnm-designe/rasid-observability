import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDatabaseTargets, collectPostgresMetrics, createDatabaseMonitor, createDatabaseWebhookNotifier } from '../src/database-monitor.mjs';
import { createMysqlAdapter } from '../src/mysql-monitor.mjs';
import { createMongoAdapter } from '../src/mongodb-monitor.mjs';

test('database target validation rejects unsupported engines and invalid URLs', () => {
  assert.throws(() => validateDatabaseTargets('[]x'));
  assert.throws(() => validateDatabaseTargets([{id:12,engine:'postgresql',connectionString:'postgres://u:p@localhost/db'}]), /unique valid id/);
  assert.equal(validateDatabaseTargets([{id:'mongo1',engine:'mongodb',connectionString:'mongodb://localhost/db'}])[0].engine,'mongodb');
  assert.equal(validateDatabaseTargets([{id:'mysql1',engine:'mysql',connectionString:'mysql://u:p@localhost/db'}])[0].engine,'mysql');
  assert.equal(validateDatabaseTargets([{id:'maria1',engine:'mariadb',connectionString:'mysql://u:p@localhost/db'}])[0].engine,'mariadb');
  assert.throws(() => validateDatabaseTargets([{id:'db1',engine:'postgresql',connectionString:'https://example.com/db'}]), /selected database engine/);
  assert.throws(() => validateDatabaseTargets([{id:'db1',engine:'postgresql',connectionString:'postgres://u:p@localhost/db'},{id:'db1',engine:'postgresql',connectionString:'postgres://u:p@localhost/db'}]), /unique/);
});

test('database target validation clamps polling interval and keeps credentials server-side', () => {
  const [target] = validateDatabaseTargets([{id:'primary',name:'Primary DB',engine:'postgresql',connectionString:'postgres://user:secret@localhost/app',intervalMs:1}]);
  assert.equal(target.intervalMs,15000);
  assert.equal(target.name,'Primary DB');
  assert.equal(target.connectionString,'postgres://user:secret@localhost/app');
});

test('database monitor ownership must bind both project and organization', () => {
  const [target] = validateDatabaseTargets([{
    id:'scoped-db',engine:'postgresql',connectionString:'postgres://monitor:secret@localhost/app',
    projectId:'app-a',organizationId:'org-a'
  }]);
  assert.equal(target.projectId,'app-a');
  assert.equal(target.organizationId,'org-a');
  assert.throws(() => validateDatabaseTargets([{
    id:'partial-db',engine:'postgresql',connectionString:'postgres://monitor:secret@localhost/app',
    projectId:'app-a'
  }]), /projectId and organizationId/);
  assert.throws(() => validateDatabaseTargets([{
    id:'invalid-scope',engine:'postgresql',connectionString:'postgres://monitor:secret@localhost/app',
    projectId:'app-a',organizationId:'invalid org'
  }]), /projectId and organizationId/);
});

test('PostgreSQL collector returns connection, capacity, storage and lock metrics', async () => {
  const queries=[];
  const pool={connect:async()=>({query:async sql=>{
    queries.push(sql);
    if(sql==='SELECT 1') return {rows:[{}]};
    if(sql.includes('pg_database_size')) return {rows:[{database_size_bytes:'4096'}]};
    if(sql.includes('pg_locks')) return {rows:[{lock_count:5,waiting_locks:1}]};
    if(sql.includes('pg_stat_user_tables')) return {rows:[{schemaname:'public',table_name:'orders',total_size_bytes:'2048',estimated_rows:'12'}]};
    if(sql.includes('pg_stat_statements')) return {rows:[{slow_queries:3,max_query_ms:5000,max_mean_query_ms:1200}]};
    if(sql.includes('pg_stat_activity')) return {rows:[{active_connections:2,total_connections:4,max_connections:100,waiting_connections:1,longest_active_query_ms:250}]};
    return {rows:[{transactions:'99',deadlocks:'2'}]};
  },release(){}})};
  const m=await collectPostgresMetrics(pool);
  assert.equal(m.status,'healthy');
  assert.equal(m.databaseSizeBytes,4096);
  assert.equal(m.activeConnections,2);
  assert.equal(m.connectionUtilizationPercent,4);
  assert.equal(m.waitingLocks,1);
  assert.equal(m.deadlocks,2);
  assert.equal(m.tableCount,1);
  assert.equal(m.largestTables[0].name,'orders');
  assert.equal(m.slowQueries,3);
  assert.equal(m.slowQueryMaxMs,5000);
  assert.equal(queries.length,7);
});

test('database monitor records disconnection and recovery without exposing connection strings', async () => {
  let fail=true;
  class FakePool {
    async connect(){ if(fail) throw new Error('connection failed postgres://user:secret@db/app'); return {query:async sql=>{
      if(sql==='SELECT 1') return {rows:[{}]};
      if(sql.includes('pg_database_size')) return {rows:[{database_size_bytes:'1'}]};
      if(sql.includes('pg_stat_activity')) return {rows:[{active_connections:1,total_connections:1,max_connections:10}]};
      if(sql.includes('pg_locks')) return {rows:[{lock_count:0,waiting_locks:0}]};
      return {rows:[{transactions:'1',deadlocks:'0'}]};
    },release(){}}}
    async end(){}
  }
  const targets=validateDatabaseTargets([{id:'primary',engine:'postgresql',connectionString:'postgres://user:secret@db/app'}]);
  const monitor=createDatabaseMonitor(targets,FakePool);
  await monitor.start();
  assert.equal(monitor.get('primary').status,'disconnected');
  assert.doesNotMatch(monitor.get('primary').error,/secret/);
  fail=false;
  const recovered=await monitor.checkNow('primary');
  assert.equal(recovered.status,'healthy');
  assert.ok(recovered.history.some(x=>x.type==='recovered'));
  await monitor.close();
});

test('database monitor raises and resolves performance alerts', async () => {
  let overloaded=true;
  class AlertPool {
    async connect(){return {query:async sql=>{
      if(sql==='SELECT 1') return {rows:[{}]};
      if(sql.includes('pg_database_size')) return {rows:[{database_size_bytes:'10'}]};
      if(sql.includes('pg_locks')) return {rows:[{lock_count:overloaded?2:0,waiting_locks:overloaded?1:0}]};
      if(sql.includes('pg_stat_activity')) return {rows:[{active_connections:overloaded?9:1,total_connections:overloaded?9:1,max_connections:10,waiting_connections:overloaded?1:0,longest_active_query_ms:overloaded?12000:10}]};
      if(sql.includes('pg_stat_user_tables')) return {rows:[]};
      if(sql.includes('pg_stat_statements')) return {rows:[{slow_queries:overloaded?2:0,max_query_ms:overloaded?5000:10,max_mean_query_ms:overloaded?2000:10}]};
      return {rows:[{transactions:'2',deadlocks:'0'}]};
    },release(){}}}
    async end(){}
  }
  const target=validateDatabaseTargets([{id:'alert-db',engine:'postgresql',connectionString:'postgres://u:p@db/app',connectionAlertPercent:80,longQueryAlertMs:1000}]);
  const monitor=createDatabaseMonitor(target,AlertPool);
  await monitor.start();
  const active=monitor.get('alert-db').activeAlerts.map(x=>x.code);
  assert.ok(active.includes('CONNECTIONS_HIGH'));
  assert.ok(active.includes('LOCK_WAIT'));
  assert.ok(active.includes('SLOW_QUERIES'));
  assert.ok(active.includes('LONG_RUNNING_QUERY'));
  overloaded=false;
  const cleared=await monitor.checkNow('alert-db');
  assert.equal(cleared.activeAlerts.length,0);
  assert.ok(cleared.history.some(x=>x.type==='resolved'&&x.code==='LOCK_WAIT'));
  await monitor.close();
});

test('database alert webhook requires HTTPS and sends sanitized event payload', async () => {
  assert.throws(() => createDatabaseWebhookNotifier('http://example.com/hook'), /HTTPS/);
  assert.throws(() => createDatabaseWebhookNotifier('https://user:pass@example.com/hook'), /HTTPS/);
  let sent;
  const notify=createDatabaseWebhookNotifier('https://alerts.example.com/hook',async (url,options)=>{
    sent={url:String(url),options};
    return {ok:true};
  });
  await notify({databaseId:'primary',type:'alert',code:'LOCK_WAIT'});
  assert.equal(sent.url,'https://alerts.example.com/hook');
  assert.equal(sent.options.method,'POST');
  assert.equal(JSON.parse(sent.options.body).databaseId,'primary');
  assert.equal(JSON.parse(sent.options.body).source,'RASID Observability');
});

test('database alert webhook retries transient failures with bounded attempts', async () => {
  let calls = 0;
  const notify = createDatabaseWebhookNotifier('https://alerts.example.com/hook', async () => {
    calls++;
    return calls < 3 ? {ok:false,status:503} : {ok:true,status:200};
  }, {retries:2,baseDelayMs:0});
  await notify({databaseId:'primary',type:'alert',code:'LOCK_WAIT'});
  assert.equal(calls,3);

  calls = 0;
  const failing = createDatabaseWebhookNotifier('https://alerts.example.com/hook', async () => {
    calls++;
    return {ok:false,status:400};
  }, {retries:4,baseDelayMs:0});
  await assert.rejects(failing({databaseId:'primary'}), /delivery failed/);
  assert.equal(calls,1);
});

test('MySQL adapter collects connection, storage, table, lock and slow query metrics', async () => {
  const sql=[];
  const adapter=createMysqlAdapter(()=>({
    async getConnection(){return {
      async query(statement,params){
        sql.push(statement);
        if(statement==='SELECT 1')return [[{ok:1}],[]];
        if(statement.includes('information_schema.tables')&&statement.includes('COUNT(*) AS table_count'))return [[{database_size_bytes:4096,table_count:2}],[]];
        if(statement.includes('SHOW GLOBAL STATUS'))return [[
          {Variable_name:'Threads_connected',Value:'8'},
          {Variable_name:'Threads_running',Value:'2'},
          {Variable_name:'Slow_queries',Value:'4'},
          {Variable_name:'Innodb_deadlocks',Value:'1'},
          {Variable_name:'Com_commit',Value:'20'},
          {Variable_name:'Com_rollback',Value:'2'}
        ],[]];
        if(statement.includes('SHOW GLOBAL VARIABLES'))return [[{Variable_name:'max_connections',Value:'100'}],[]];
        if(statement.includes('information_schema.PROCESSLIST'))return [[{active_connections:3,longest_active_query_ms:4500}],[]];
        if(statement.includes('LIMIT 10'))return [[{table_name:'orders',total_size_bytes:2048,estimated_rows:50}],[]];
        if(statement.includes('data_lock_waits'))return [[{waiting_locks:1}],[]];
        if(statement.includes('events_statements_summary_by_digest'))return [[{slow_queries:2,max_query_ms:3000,max_mean_query_ms:900}],[]];
        return [[],[]];
      },
      release(){}
    }},
    async end(){}
  }));
  const pool=adapter.createPool({connectionString:'mysql://user:secret@db/app'});
  const metrics=await adapter.collect(pool,{slowQueryThresholdMs:500});
  assert.equal(metrics.status,'healthy');
  assert.equal(metrics.databaseSizeBytes,4096);
  assert.equal(metrics.tableCount,2);
  assert.equal(metrics.activeConnections,3);
  assert.equal(metrics.totalConnections,8);
  assert.equal(metrics.connectionUtilizationPercent,8);
  assert.equal(metrics.waitingLocks,1);
  assert.equal(metrics.slowQueries,2);
  assert.equal(metrics.deadlocks,1);
  assert.ok(sql.length>=8);
  await pool.end();
});

test('MongoDB adapter collects storage, connection, collection and operation metrics', async () => {
  const commands=[];
  const database={
    async command(command){commands.push(command);if(command.ping)return {ok:1};if(command.dbStats)return {storageSize:4096,dataSize:2048,indexSize:512,collections:3};if(command.collStats)return {storageSize:100,totalIndexSize:20,count:5};return {};},
    collection(){return {countDocuments:async()=>7};},
    listCollections(){return {toArray:async()=>[{name:'orders'},{name:'users'}]};}
  };
  const admin={command:async()=>({connections:{current:8,available:92},globalLock:{currentQueue:{total:1},activeClients:{total:3}},opLatencies:{reads:{ops:10,latency:5000},writes:{ops:5,latency:3000}},transactions:{total:9}})};
  const client={connect:async()=>{},db:name=>name==='admin'?admin:database,close:async()=>{}};
  class FakeMongoClient { constructor(){return client;} }
  const adapter=createMongoAdapter(FakeMongoClient);
  const pool=adapter.createPool({connectionString:'mongodb://user:secret@localhost/app'});
  const metrics=await adapter.collect(pool,{slowQueryThresholdMs:500});
  assert.equal(metrics.status,'healthy');
  assert.equal(metrics.databaseSizeBytes,4608);
  assert.equal(metrics.tableCount,3);
  assert.equal(metrics.totalConnections,8);
  assert.equal(metrics.maxConnections,100);
  assert.equal(metrics.waitingLocks,1);
  assert.equal(metrics.slowQueries,7);
  assert.equal(metrics.averageOperationLatencyMs,0.533);
  assert.equal(metrics.largestTables[0].name,'orders');
  await pool.close();
});

test('database monitor redacts MySQL and MongoDB credentials from connection errors', async () => {
  for (const [engine,uri] of [['mysql','mysql://user:secret@db/app'],['mongodb','mongodb+srv://user:secret@db.example/app']]) {
    class BrokenPool { async connect(){throw new Error('connect failed '+uri)} async end(){} async close(){} }
    const adapters={[engine]:{createPool:()=>new BrokenPool(),collect:async()=>{throw new Error('connect failed '+uri)}}};
    const target=validateDatabaseTargets([{id:'broken',engine,connectionString:uri}]);
    const monitor=createDatabaseMonitor(target,adapters);
    await monitor.start();
    assert.equal(monitor.get('broken').status,'disconnected');
    assert.doesNotMatch(monitor.get('broken').error,/secret/);
    await monitor.close();
  }
});

test('database monitor dispatches each configured engine to its own adapter', async () => {
  const collected=[];
  const adapters={};
  for(const engine of ['mysql','mariadb','mongodb']){
    adapters[engine]={
      createPool:()=>({end:async()=>{},close:async()=>{}}),
      collect:async()=>{collected.push(engine);return {status:'healthy',checkedAt:new Date().toISOString(),connectionUtilizationPercent:0,waitingLocks:0,slowQueries:null,longestActiveQueryMs:0};}
    };
  }
  const targets=validateDatabaseTargets([
    {id:'mysql-a',engine:'mysql',connectionString:'mysql://u:p@localhost/a'},
    {id:'maria-a',engine:'mariadb',connectionString:'mysql://u:p@localhost/b'},
    {id:'mongo-a',engine:'mongodb',connectionString:'mongodb://localhost/c'}
  ]);
  const monitor=createDatabaseMonitor(targets,adapters);
  await monitor.start();
  assert.deepEqual(collected,['mysql','mariadb','mongodb']);
  assert.equal(monitor.list().length,3);
  await monitor.close();
});

test('database monitor calculates storage growth and can alert on rapid growth', async () => {
  let size=1000;
  class GrowthPool {
    async connect(){return {query:async sql=>{
      if(sql==='SELECT 1')return {rows:[{}]};
      if(sql.includes('pg_database_size'))return {rows:[{database_size_bytes:String(size)}]};
      if(sql.includes('pg_locks'))return {rows:[{lock_count:0,waiting_locks:0}]};
      if(sql.includes('pg_stat_activity'))return {rows:[{active_connections:1,total_connections:1,max_connections:100,longest_active_query_ms:0}]};
      if(sql.includes('pg_stat_user_tables'))return {rows:[]};
      if(sql.includes('pg_stat_statements'))return {rows:[{slow_queries:0,max_query_ms:0,max_mean_query_ms:0}]};
      return {rows:[{transactions:'1',deadlocks:'0'}]};
    },release(){}}}
    async end(){}
  }
  const target=validateDatabaseTargets([{id:'growth-db',engine:'postgresql',connectionString:'postgres://u:p@db/app',storageGrowthAlertBytesPerHour:1000}]);
  const monitor=createDatabaseMonitor(target,GrowthPool);
  await monitor.start();
  assert.equal(monitor.get('growth-db').databaseSizeGrowthBytesPerHour,null);
  size=2000;
  const next=await monitor.checkNow('growth-db');
  assert.equal(next.databaseSizeDeltaBytes,1000);
  assert.equal(next.databaseSizeGrowthPercent,100);
  assert.ok(next.activeAlerts.some(alert=>alert.code==='STORAGE_GROWTH_HIGH'));
  await monitor.close();
});
