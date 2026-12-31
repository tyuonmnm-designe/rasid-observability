import crypto from 'node:crypto';
import { readFile, writeFile, rename, chmod } from 'node:fs/promises';

const path = '.env';
const username = 'rasid_owner';
const readValue = (lines, key) => {
  const line = lines.find(item => item.startsWith(key + '='));
  if (!line) return undefined;
  const raw = line.slice(key.length + 1).trim();
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try { return JSON.parse(raw); } catch { throw new Error(`قيمة ${key} في .env ليست JSON صالحاً.`); }
  }
  return raw;
};
const encode = value => JSON.stringify(JSON.stringify(value));
let lines = [];
try { lines = (await readFile(path, 'utf8')).split(/\r?\n/); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

let users = readValue(lines, 'DASHBOARD_USERS');
let tokens = readValue(lines, 'PROJECT_TOKENS');
try {
  users = users ? JSON.parse(users) : {};
  tokens = tokens ? JSON.parse(tokens) : {};
} catch { throw new Error('تعذر قراءة DASHBOARD_USERS أو PROJECT_TOKENS؛ لم يتم تعديل .env حفاظاً على إعداداتك.'); }
if (!users || typeof users !== 'object' || Array.isArray(users) || !tokens || typeof tokens !== 'object' || Array.isArray(tokens)) {
  throw new Error('تنسيق DASHBOARD_USERS أو PROJECT_TOKENS غير صحيح؛ لم يتم تعديل .env.');
}

let changed = false;
if (!Object.values(users).some(user => user && typeof user.password === 'string' && user.password.length >= 16)) {
  users[username] = { password: crypto.randomBytes(24).toString('base64url'), organizationId: 'org-demo', role: 'owner' };
  changed = true;
}
if (!Object.values(tokens).some(project => project && typeof project.token === 'string' && project.token.length >= 24)) {
  tokens['demo-app'] = { token: crypto.randomBytes(32).toString('base64url'), organizationId: 'org-demo' };
  changed = true;
}
const setLine = (key, value) => {
  const index = lines.findIndex(item => item.startsWith(key + '='));
  const line = key + '=' + encode(value);
  if (index >= 0) lines[index] = line;
  else lines.push(line);
};
if (changed) {
  setLine('DASHBOARD_USERS', users);
  setLine('PROJECT_TOKENS', tokens);
  const temp = path + '.tmp';
  await writeFile(temp, lines.filter((line, i, all) => i < all.length - 1 || line !== '').join('\n').replace(/\n*$/, '\n'), { encoding: 'utf8', mode: 0o600 });
  await chmod(temp, 0o600);
  await rename(temp, path);
  process.stdout.write('تم استكمال بيانات الدخول ورمز المشروع الناقصة مع الحفاظ على بقية إعدادات .env.\n');
} else {
  process.stdout.write('إعدادات الدخول ورمز المشروع مكتملة؛ لم يتم تغيير .env.\n');
}
