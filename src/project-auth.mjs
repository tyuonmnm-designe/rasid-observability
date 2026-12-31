import crypto from 'node:crypto';

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function normalizeProjectTokens(raw) {
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; }
  catch { throw new Error('PROJECT_TOKENS must be valid JSON.'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('PROJECT_TOKENS must be an object keyed by project ID.');
  }
  const normalized = {};
  const seen = new Set();
  for (const [projectId, value] of Object.entries(parsed)) {
    if (!PROJECT_ID_PATTERN.test(projectId)) throw new Error('PROJECT_TOKENS contains an invalid project ID.');
    const config = typeof value === 'string' ? { token: value } : value;
    if (!config || typeof config !== 'object' || Array.isArray(config) ||
        typeof config.token !== 'string' || config.token.length < 24) {
      throw new Error('Each project token must contain at least 24 characters.');
    }
    const organizationId = config.organizationId ?? 'default';
    if (typeof organizationId !== 'string' || !PROJECT_ID_PATTERN.test(organizationId)) {
      throw new Error('Each project must have a valid organizationId.');
    }
    if (seen.has(config.token)) throw new Error('Project tokens must be unique.');
    seen.add(config.token);
    normalized[projectId] = Object.freeze({ projectId, organizationId, token: config.token });
  }
  return Object.freeze(normalized);
}

export function authenticateProjectToken(authorization, projects) {
  const match = /^Bearer ([^\s]+)$/i.exec(String(authorization));
  if (!match) return null;
  const supplied = Buffer.from(match[1]);
  let authenticated = null;
  for (const project of Object.values(projects)) {
    const expected = Buffer.from(project.token);
    const equal = supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
    if (equal) authenticated = project;
  }
  return authenticated;
}
