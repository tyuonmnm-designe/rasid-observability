import { readFile } from 'node:fs/promises';

const lines = (await readFile('.env', 'utf8')).split(/\r?\n/);
function read(key) {
  const line = lines.find(item => item.startsWith(key + '='));
  if (!line) return undefined;
  let value = line.slice(key.length + 1).trim();
  if (value.startsWith('"') && value.endsWith('"')) value = JSON.parse(value);
  return value;
}
let users, tokens;
try {
  users = JSON.parse(read('DASHBOARD_USERS') || '{}');
  tokens = JSON.parse(read('PROJECT_TOKENS') || '{}');
} catch {
  throw new Error('تعذر قراءة بيانات الدخول من .env؛ لم يتم عرض أي أسرار.');
}
const candidates = Object.entries(users).filter(([, value]) => value && typeof value.password === 'string' && value.password.length >= 16);
const [username, account] = candidates.find(([name]) => name === 'rasid_owner') || candidates[0] || [];
const [projectId, project] = Object.entries(tokens).find(([, value]) => value && typeof value.token === 'string' && value.token.length >= 24) || [];
if (!username || !account || !projectId || !project) throw new Error('بيانات الديمو غير مكتملة. نفّذ npm run setup:demo أو npm run reset:login.');
console.log('RASID Demo credentials (read directly from .env)');
console.log('Dashboard URL: http://127.0.0.1:4100');
console.log('Username: ' + username);
console.log('Password: ' + account.password);
console.log('Project ID: ' + projectId);
console.log('Project token: ' + project.token);
