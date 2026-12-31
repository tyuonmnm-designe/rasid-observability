import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeProjectTokens, authenticateProjectToken } from '../src/project-auth.mjs';

test('legacy project token configuration remains compatible and defaults to the default organization', () => {
  const projects = normalizeProjectTokens('{"alpha":"a-very-long-project-token-alpha-123456"}');
  assert.equal(projects.alpha.projectId, 'alpha');
  assert.equal(projects.alpha.organizationId, 'default');
  assert.equal(authenticateProjectToken('Bearer a-very-long-project-token-alpha-123456', projects).projectId, 'alpha');
});

test('structured project tokens bind each project to its organization', () => {
  const projects = normalizeProjectTokens({
    'project-a': { token: 'project-a-secret-token-with-more-than-24', organizationId: 'org-a' },
    'project-b': { token: 'project-b-secret-token-with-more-than-24', organizationId: 'org-b' }
  });
  assert.equal(projects['project-a'].organizationId, 'org-a');
  assert.equal(projects['project-b'].organizationId, 'org-b');
  assert.equal(authenticateProjectToken('Bearer project-a-secret-token-with-more-than-24', projects).projectId, 'project-a');
});

test('invalid, short, duplicate and malformed project credentials are rejected', () => {
  assert.throws(() => normalizeProjectTokens('{bad json'));
  assert.throws(() => normalizeProjectTokens('[]'));
  assert.throws(() => normalizeProjectTokens({ 'bad id': 'long-enough-project-token-value-123' }));
  assert.throws(() => normalizeProjectTokens({ alpha: 'short' }));
  assert.throws(() => normalizeProjectTokens({
    alpha: 'same-token-value-with-more-than-24',
    beta: 'same-token-value-with-more-than-24'
  }));
});

test('authentication rejects absent, malformed and unknown tokens', () => {
  const projects = normalizeProjectTokens({ alpha: 'a-very-long-project-token-alpha-123456' });
  assert.equal(authenticateProjectToken('', projects), null);
  assert.equal(authenticateProjectToken('Basic abc', projects), null);
  assert.equal(authenticateProjectToken('Bearer unknown-token-value-long-enough-123', projects), null);
});
