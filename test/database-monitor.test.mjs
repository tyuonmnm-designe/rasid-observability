import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDatabaseTargets, collectPostgresMetrics, createDatabaseMonitor } from '../src/database-monitor.mjs';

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
