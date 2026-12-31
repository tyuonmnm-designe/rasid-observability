import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDatabaseTargets, collectPostgresMetrics, createDatabaseMonitor, createDatabaseWebhookNotifier } from '../src/database-monitor.mjs';

test('database target validation rejects unsupported engines and invalid URLs', () => {
  assert.throws(() => validateDatabaseTargets('[]x'));
  assert.throws(() => validateDatabaseTargets([{id:'db1',engine:'mysql',connectionString:'mysql://u:p@localhost/db'}]), /Only postgresql/);
  assert.throws(() => validateDatabaseTargets([{id:'db1',engine:'postgresql',connectionString:'https://example.com/db'}]), /PostgreSQL/);
  assert.throws(() => validateDatabaseTargets([{id:'db1',engine:'postgresql',connectionString:'postgres://u:p@localhost/db'},{id:'db1',engine:'postgresql',connectionString:'postgres://u:p@localhost/db'}]), /unique/);
});

test('database target validation clamps polling interval and keeps credentials server-side', () => {
  const [target] = validateDatabaseTargets([{id:'primary',name:'Primary DB',engine:'postgresql',connectionString:'postgres://user:secret@localhost/app',intervalMs:1}]);
  assert.equal(target.intervalMs,15000);
  assert.equal(target.name,'Primary DB');
  assert.equal(target.connectionString,'postgres://user:secret@localhost/app');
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
