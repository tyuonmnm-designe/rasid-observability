import test from 'node:test';
import assert from 'node:assert/strict';
import { Pool } from 'pg';
import { createMysqlAdapter } from '../src/mysql-monitor.mjs';
import { MongoClient } from 'mongodb';
import { collectPostgresMetrics } from '../src/database-monitor.mjs';
import { collectMongoMetrics } from '../src/mongodb-monitor.mjs';

const postgresUrl=process.env.TEST_POSTGRES_URL;
const mysqlUrl=process.env.TEST_MYSQL_URL;
const mariaUrl=process.env.TEST_MARIADB_URL;
const mongoUrl=process.env.TEST_MONGODB_URL;

test('PostgreSQL integration collector works against a real server', {skip:!postgresUrl}, async()=>{
  const pool=new Pool({connectionString:postgresUrl,max:1,connectionTimeoutMillis:5000});
  try {
    const metrics=await collectPostgresMetrics(pool);
    assert.equal(metrics.status,'healthy');
    assert.ok(metrics.connectionMs>=0);
    assert.ok(metrics.databaseSizeBytes>=0);
    assert.ok(metrics.maxConnections>0);
  } finally { await pool.end(); }
});

for(const [name,url] of [['MySQL',mysqlUrl],['MariaDB',mariaUrl]]) {
  test(name+' integration collector works against a real server',{skip:!url},async()=>{
    const adapter=createMysqlAdapter((uri,options)=>{
      const mysql=requireMysql();
      return mysql(uri,options);
    });
    const pool=adapter.createPool({connectionString:url});
    try {
      const metrics=await adapter.collect(pool);
      assert.equal(metrics.status,'healthy');
      assert.ok(metrics.connectionMs>=0);
      assert.ok(metrics.databaseSizeBytes>=0);
      assert.ok(metrics.maxConnections>0);
    } finally { await pool.end(); }
  });
}

function requireMysql() {
  // The adapter factory is injected here so integration tests use the same driver implementation as the app.
  return mysqlCreatePool;
}
import { createPool as mysqlCreatePool } from 'mysql2/promise';

test('MongoDB integration collector works against a real server',{skip:!mongoUrl},async()=>{
  const client=new MongoClient(mongoUrl,{serverSelectionTimeoutMS:5000,maxPoolSize:2});
  try {
    const metrics=await collectMongoMetrics(client);
    assert.equal(metrics.status,'healthy');
    assert.ok(metrics.connectionMs>=0);
    assert.ok(metrics.databaseSizeBytes>=0);
    assert.ok(metrics.totalConnections>=0);
  } finally { await client.close(); }
});
