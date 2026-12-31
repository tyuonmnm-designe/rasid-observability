import '../src/load-env.mjs';
let users, tokens;
try { users = JSON.parse(process.env.DASHBOARD_USERS || '{}'); tokens = JSON.parse(process.env.PROJECT_TOKENS || '{}'); }
catch { throw new Error('Invalid credentials in .env'); }
const [username, account] = Object.entries(users)[0] || [];
const [projectId, project] = Object.entries(tokens)[0] || [];
if (!username || !account?.password || !projectId || !project?.token) throw new Error('Demo credentials are not configured.');
console.log('RASID Demo credentials');
console.log('Dashboard URL: the forwarded port 4100');
console.log('Username: ' + username);
console.log('Password: ' + account.password);
console.log('Project ID: ' + projectId);
console.log('Project token: ' + project.token);
