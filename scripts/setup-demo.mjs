import crypto from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const username = 'rasid_owner';
const password = crypto.randomBytes(24).toString('base64url');
const projectToken = crypto.randomBytes(32).toString('base64url');
const values = {
  NODE_ENV: 'production',
  DASHBOARD_USERS: JSON.stringify({ [username]: { password, organizationId: 'org-demo', role: 'owner' } }),
  PROJECT_TOKENS: JSON.stringify({ 'demo-app': { token: projectToken, organizationId: 'org-demo' } })
};
const content = Object.entries(values).map(([key, value]) => key + '=' + JSON.stringify(value)).join('\n') + '\n';
try {
  await writeFile('.env', content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  process.stdout.write('تم إنشاء إعدادات راصد التجريبية بأسرار عشوائية محفوظة محلياً في .env.\n');
} catch (error) {
  if (error.code === 'EEXIST') process.stdout.write('ملف .env موجود؛ لم يتم استبدال إعداداتك الحالية.\n');
  else throw error;
}
