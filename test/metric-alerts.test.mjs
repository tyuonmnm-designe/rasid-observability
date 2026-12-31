import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetricAlertEngine, normalizeMetricAlertRules } from '../src/metric-alerts.mjs';

const metric = (value, overrides = {}) => ({
  projectId: 'app-a', organizationId: 'org-a', service: 'api', name: 'http.errors',
  type: 'gauge', value, timestamp: 1000, ...overrides
});

test('metric alert rules reject invalid or duplicate configuration', () => {
  assert.throws(() => normalizeMetricAlertRules('{bad'), /valid JSON/);
  assert.throws(() => normalizeMetricAlertRules([{ id: 'x', operator: 'eq', threshold: 1 }]), /unique id/);
  assert.throws(() => normalizeMetricAlertRules([{ id: 'x', operator: 'gt', threshold: 1 }, { id: 'x', operator: 'lt', threshold: 2 }]), /unique id/);
});

test('metric alerts fire once, update while active, and resolve below threshold', () => {
  const engine = createMetricAlertEngine([{ id: 'errors-high', name: 'http.errors', operator: 'gt', threshold: 5, severity: 'critical' }]);
  const fired = engine.evaluate([metric(8)]);
  assert.equal(fired.length, 1);
  assert.equal(fired[0].eventType, 'alert_firing');
  assert.equal(fired[0].severity, 'critical');
  assert.equal(engine.evaluate([metric(10, { timestamp: 2000 })]).length, 0);
  assert.equal(engine.list()[0].value, 10);
  const resolved = engine.evaluate([metric(2, { timestamp: 3000 })]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].eventType, 'alert_resolved');
  assert.equal(engine.list().length, 0);
});

test('metric alert rules scope independently by project and service', () => {
  const engine = createMetricAlertEngine([{ id: 'latency', projectId: 'app-a', service: 'api', operator: 'gte', threshold: 500 }]);
  assert.equal(engine.evaluate([metric(900, { projectId: 'app-b' })]).length, 0);
  assert.equal(engine.evaluate([metric(900, { service: 'worker' })]).length, 0);
  assert.equal(engine.evaluate([metric(900)]).length, 1);
});

test('metric alert state can be restored after restart', () => {
  const rule = [{ id: 'high', operator: 'gt', threshold: 5 }];
  const first = createMetricAlertEngine(rule);
  first.evaluate([metric(7)]);
  const restored = createMetricAlertEngine(rule, first.list());
  assert.equal(restored.list().length, 1);
  assert.equal(restored.evaluate([metric(9)]).length, 0);
  assert.equal(restored.evaluate([metric(1)]).length, 1);
});
