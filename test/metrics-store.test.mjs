import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMetricsStore } from '../src/metrics-store.mjs';

test('metrics store persists metrics and events across restart with restricted file permissions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rasid-metrics-'));
  const file = join(dir, 'nested', 'metrics.json');
  try {
    const store = createMetricsStore(file);
    const points = Array.from({ length: 5100 }, (_, i) => ({ id: i }));
    const events = Array.from({ length: 220 }, (_, i) => ({ id: i }));
    const alerts = [{ id: 'rule:org:project:api', status: 'firing' }];
    await store.save({ points, events, alerts });
    const restored = await createMetricsStore(file).load();
    assert.equal(restored.points.length, 5000);
    assert.equal(restored.points[0].id, 100);
    assert.equal(restored.events.length, 200);
    assert.equal(restored.events[0].id, 0);
    assert.deepEqual(restored.alerts, alerts);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).events[0], { id: 0 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('metrics store returns an empty state when no file exists', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rasid-metrics-empty-'));
  try {
    assert.deepEqual(await createMetricsStore(join(dir, 'missing.json')).load(), { points: [], events: [], alerts: [] });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('metrics store serializes concurrent writes without losing the last snapshot', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rasid-metrics-queue-'));
  const file = join(dir, 'metrics.json');
  try {
    const store = createMetricsStore(file);
    await Promise.all([
      store.save({ points: [{ version: 1 }], events: [] }),
      store.save({ points: [{ version: 2 }], events: [] }),
      store.save({ points: [{ version: 3 }], events: [] })
    ]);
    assert.deepEqual((await store.load()).points, [{ version: 3 }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
