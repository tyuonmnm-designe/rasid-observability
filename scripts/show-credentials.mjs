import '../src/load-env.mjs';
let users, tokens;
try {
  users = JSON.parse(process.env.DASHBOARD_USERS || '{}');
  tokens = JSON.parse(process.env.PROJECT_TOKENS || '{}');
} catch {
  throw new Error('Invalid credentials in .env');
}
const [username, account] = Object.entries(users).find(([, value]) => value && typeof value.password === 'string' && value.password.length >= 16) || [];
const [projectId, project] = Object.entries(tokens).find(([, value]) => value && typeof value.token === 'string' && value.token.length >= 24) || [];
if (!username || !account || !projectId || !project) throw new Error('Demo credentials are not configured. Run: npm run setup:demo');
console.log('RASID Demo credentials');
console.log('Dashboard URL: the forwarded port 4100');
console.log('Username: ' + username);
console.log('Password: ' + account.password);
console.log('Project ID: ' + projectId);
console.log('Project token: ' + project.token);
