// Local demo launcher: make the project .env authoritative in non-production.
// Production deployments continue to use injected environment variables.
if (process.env.NODE_ENV !== 'production') {
  for (const key of ['DASHBOARD_USERS','PROJECT_TOKENS','DASHBOARD_USER','DASHBOARD_PASSWORD']) {
    delete process.env[key];
  }
}
await import('../src/app.mjs');
