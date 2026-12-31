const ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const TYPES = new Set(['counter','gauge','histogram','error','availability']);
const OPERATORS = new Set(['gt','gte','lt','lte']);

export function normalizeMetricAlertRules(raw = '[]') {
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw; }
  catch { throw new Error('METRIC_ALERT_RULES must be valid JSON.'); }
  if (!Array.isArray(parsed) || parsed.length > 100) throw new Error('METRIC_ALERT_RULES must be an array of at most 100 rules.');
  const seen = new Set();
  return parsed.map(rule => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) || !ID.test(rule.id || '') ||
      seen.has(rule.id) || !OPERATORS.has(rule.operator) || typeof rule.threshold !== 'number' ||
      !Number.isFinite(rule.threshold) || (rule.type !== undefined && !TYPES.has(rule.type)) ||
      (rule.severity !== undefined && !['info','warning','critical'].includes(rule.severity))) {
      throw new Error('Each metric alert rule needs a unique id, supported operator, finite threshold, and valid optional type/severity.');
    }
    seen.add(rule.id);
    for (const key of ['projectId','service','name']) {
      if (rule[key] !== undefined && (typeof rule[key] !== 'string' || !rule[key].trim() || rule[key].length > 128)) {
        throw new Error('Invalid metric alert rule filter: ' + key);
      }
    }
    return Object.freeze({
      id: rule.id,
      ...(rule.projectId ? { projectId: rule.projectId } : {}),
      ...(rule.service ? { service: rule.service } : {}),
      ...(rule.name ? { name: rule.name } : {}),
      ...(rule.type ? { type: rule.type } : {}),
      operator: rule.operator,
      threshold: rule.threshold,
      severity: rule.severity || 'warning',
      message: typeof rule.message === 'string' ? rule.message.slice(0, 180) : rule.id + ' threshold exceeded'
    });
  });
}

function breached(value, operator, threshold) {
  if (operator === 'gt') return value > threshold;
  if (operator === 'gte') return value >= threshold;
  if (operator === 'lt') return value < threshold;
  return value <= threshold;
}

export function createMetricAlertEngine(rawRules = '[]', initialAlerts = []) {
  const rules = normalizeMetricAlertRules(rawRules);
  const active = new Map();
  for (const alert of Array.isArray(initialAlerts) ? initialAlerts : []) {
    if (alert?.status === 'firing' && typeof alert.id === 'string') active.set(alert.id, { ...alert });
  }
  return Object.freeze({
    evaluate(metrics) {
      const latest = new Map();
      for (const metric of metrics) {
        for (const rule of rules) {
          if ((rule.projectId && rule.projectId !== metric.projectId) ||
            (rule.service && rule.service !== metric.service) ||
            (rule.name && rule.name !== metric.name) ||
            (rule.type && rule.type !== metric.type)) continue;
          const id = rule.id + ':' + metric.organizationId + ':' + metric.projectId + ':' + metric.service;
          latest.set(id, { rule, metric });
        }
      }
      const changes = [];
      for (const [id, { rule, metric }] of latest) {
        const previous = active.get(id);
        if (breached(metric.value, rule.operator, rule.threshold)) {
          if (previous) {
            active.set(id, { ...previous, value: metric.value, lastSeen: metric.timestamp });
          } else {
            const alert = {
              id, ruleId: rule.id, organizationId: metric.organizationId, projectId: metric.projectId,
              service: metric.service, metricName: metric.name, type: metric.type, value: metric.value,
              operator: rule.operator, threshold: rule.threshold, severity: rule.severity,
              message: rule.message, status: 'firing', startedAt: metric.timestamp, lastSeen: metric.timestamp
            };
            active.set(id, alert);
            changes.push({ ...alert, eventType: 'alert_firing', timestamp: metric.timestamp });
          }
        } else if (previous) {
          active.delete(id);
          changes.push({ ...previous, value: metric.value, status: 'resolved', eventType: 'alert_resolved', timestamp: metric.timestamp });
        }
      }
      return changes;
    },
    list() { return [...active.values()].map(alert => ({ ...alert })); },
    restore(alerts) { active.clear(); for (const alert of Array.isArray(alerts) ? alerts : []) if (alert?.status === 'firing' && typeof alert.id === 'string') active.set(alert.id, { ...alert }); }
  });
}
