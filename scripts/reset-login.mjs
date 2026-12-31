import crypto from 'node:crypto';
import { readFile, writeFile, rename, chmod } from 'node:fs/promises';

const file = '.env';
let lines = [];
try { lines = (await readFile(file, 'utf8')).split(/\r?\n/); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

function read(key) {
  const line = lines.find(item => item.startsWith(key + '='));
  if (!line) return undefined;
  let value = line.slice(key.length + 1).trim();
  if (value.startsWith('"') && value.endsWith('"')) value = JSON.parse(value);
  return value;
}
function object(key) {
  const raw = read(key);
  if (!raw) return {};
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(key + ' must be a JSON object.');
  return value;
}
const users = object('DASHBOARD_USERS');
const tokens = object('PROJECT_TOKENS');
const previous = users.rasid_owner;
const password = crypto.randomBytes(24).toString('base64url');
users.rasid_owner = {
  password,
  organizationId: typeof previous?.organizationId === 'string' ? previous.organizationId : 'org-demo',
  role: 'owner'
};
if (!Object.values(tokens).some(item => item && typeof item.token === 'string' && item.token.length >= 24)) {
  tokens['demo-app'] = { token: crypto.randomBytes(32).toString('base64url'), organizationId: users.rasid_owner.organizationId };
}
function set(key, value) {
  const encoded = JSON.stringify(JSON.stringify(value));
  const index = lines.findIndex(item => item.startsWith(key + '='));
  if (index >= 0) lines[index] = key + '=' + encoded;
  else lines.push(key + '=' + encoded);
}
set('DASHBOARD_USERS', users);
set('PROJECT_TOKENS', tokens);
const output = lines.filter((line, index, all) => index < all.length - 1 || line !== '').join('\n').replace(/\n*$/, '\n');
const temp = file + '.tmp';
await writeFile(temp, output, { encoding: 'utf8', mode: 0o600 });
await chmod(temp, 0o600);
await rename(temp, file);
console.log('تم تعيين كلمة مرور جديدة لحساب rasid_owner وحفظها في .env بصلاحيات مقيدة.');
console.log('نفّذ npm run credentials لعرضها، ثم أعد تشغيل الخادم.');
