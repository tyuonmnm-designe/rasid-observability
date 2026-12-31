import test from 'node:test';
import assert from 'node:assert/strict';
import { createRasidClient } from '../packages/node-sdk/index.js';

const options = {
  endpoint: 'https://rasid.example',
  projectToken: 'a-project-token-that-is-long-enough-123456',
  projectId: 'demo-app',
  service: 'api'
};

test('Node SDK sends batched metrics with project authentication', async () => {
  let request;
  const client = createRasidClient({ ...options, maxBatchSize: 3, fetchImpl: async (url, init) => {
    request = { url: String(url), init };
    return { ok: true, status: 202 };
  } });
  client.counter('http.requests', 2);
  client.histogram('http.latency', 42);
  client.availability('api.up', true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(request.url, 'https://rasid.example/api/ingest');
  assert.equal(request.init.headers.authorization, 'Bearer ' + options.projectToken);
  const body = JSON.parse(request.init.body);
  assert.equal(body.metrics.length, 3);
  assert.equal(body.metrics[1].unit, 'ms');
  assert.equal(client.queued, 0);
  await client.close();
});

test('Node SDK requeues a failed batch and retries it on next flush', async () => {
  let calls = 0;
  const client = createRasidClient({ ...options, fetchImpl: async () => {
    calls++;
    if (calls === 1) return { ok: false, status: 503 };
    return { ok: true, status: 202 };
  } });
  client.gauge('cpu.usage', 78);
  await assert.rejects(client.flush(), /HTTP 503/);
  assert.equal(client.queued, 1);
  const result = await client.flush();
  assert.equal(result.accepted, 1);
  assert.equal(client.queued, 0);
  await client.close();
});

test('Node SDK validates metric types, values, and configuration', () => {
  assert.throws(() => createRasidClient({ ...options, projectToken: 'short' }), /Invalid RASID client configuration/);
  const client = createRasidClient({ ...options, fetchImpl: async () => ({ ok: true }) });
  assert.throws(() => client.availability('api.up', 2), /Invalid RASID metric|Availability/);
  assert.throws(() => client.gauge('cpu', Number.NaN), /Invalid RASID metric/);
  assert.throws(() => client.counter('requests', -1), /negative/);
});
