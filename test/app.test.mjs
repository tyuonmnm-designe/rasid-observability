import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';

let child, base, port;
const user = 'test_operator';
const password = 'test-password-for-automated-tests';
const token = 'test-project-token-long-enough';
const secondToken = 'second-project-token-long-enough';

async function freePort() {
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(err => err ? reject(err) : resolve(p));
    });
  });
}

before(async () => {
  port = await freePort();
  base = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['src/app.mjs'], {
    env: { ...process.env, PORT: String(port), NODE_ENV: 'production',
      DASHBOARD_USER: user, DASHBOARD_PASSWORD: password,
      PROJECT_TOKENS: JSON.stringify({
        'demo-app': { token, organizationId: 'org-demo' },
        'other-app': { token: secondToken, organizationId: 'org-other' }
      }),
      METRICS_STORE_FILE: '/tmp/rasid-test-' + port + '.json',
      METRIC_ALERT_RULES: JSON.stringify([{id:'errors-high',projectId:'demo-app',service:'api',name:'error-rate',type:'gauge',operator:'gt',threshold:5,severity:'critical'}]),
      DASHBOARD_USERS: JSON.stringify({
        [user]: {password,organizationId:'org-demo',role:'owner'},
        tenant_viewer: {password:'tenant-viewer-password-long',organizationId:'org-demo',role:'viewer'},
        other_admin: {password:'other-admin-password-long',organizationId:'org-other',role:'admin'}
      }) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timeout')), 8000);
    child.once('error', reject);
    child.stdout.on('data', data => {
      if (String(data).includes('RASID listening')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', code => reject(new Error('Server exited: ' + code)));
  });
});

after(() => { if (child && child.exitCode === null) child.kill('SIGTERM'); });

test('health endpoint responds', async () => {
  const r = await fetch(base + '/api/health');
  assert.equal(r.status, 200);
  assert.equal((await r.json()).status, 'ok');
});

test('production refuses to start without secure credentials and project tokens', async () => {
  const p = await freePort();
  const child = spawn(process.execPath, ['src/app.mjs'], {
    env: { ...process.env, PORT: String(p), NODE_ENV: 'production',
      DASHBOARD_USER: '', DASHBOARD_PASSWORD: '', PROJECT_TOKENS: '{}' },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise(resolve => child.once('exit', resolve));
  assert.notEqual(code, 0);
  assert.match(stderr, /Production startup blocked/);
});

test('dashboard requires authentication', async () => {
  const r = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/login');
});

test('ingest rejects missing project token', async () => {
  const r = await fetch(base + '/api/ingest', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectId: 'demo-app', service: 'api', type: 'counter', name: 'requests', value: 1 })
  });
  assert.equal(r.status, 401);
});

test('ingest accepts valid project token and summary is protected', async () => {
  const payload = { projectId: 'demo-app', service: 'api', type: 'counter', name: 'requests', value: 3 };
  const ing = await fetch(base + '/api/ingest', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(payload)
  });
  assert.equal(ing.status, 202);
  const denied = await fetch(base + '/api/summary');
  assert.equal(denied.status, 401);
  const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
  const ok = await fetch(base + '/api/summary', { headers: { authorization: auth } });
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.totals.requests, 3);
  assert.equal(data.totals.services, 1);
  assert.equal(data.projects[0].organizationId, 'org-demo');
  assert.equal(data.projects[0].projectId, 'demo-app');
  assert.equal(data.totals.healthy, 1);
  assert.equal(data.totals.stale, 0);
});


test('authenticated dashboard renders monitoring sections and controls', async () => {
  const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
  const r = await fetch(base + '/', { headers: { authorization: auth } });
  assert.equal(r.status, 200);
  const page = await r.text();
  assert.match(page, /المشاريع والخدمات المراقبة/);
  assert.match(page, /قواعد البيانات/);
  assert.match(page, /databaseCards/);
  assert.match(page, /آخر الأحداث/);
  assert.match(page, /id="filter"/);
  assert.match(page, /id="refresh"/);
  assert.match(page, /id="export"/);
  assert.match(page, /id="healthy"/);
  assert.match(page, /id="stale"/);
  assert.match(page, /src="\/dashboard\.js" defer/);
});

test('ingest rejects invalid metric values', async () => {
  const payload = { projectId: 'demo-app', service: 'api', type: 'counter', name: 'requests', value: 'not-a-number' };
  const r = await fetch(base + '/api/ingest', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify(payload)
  });
  assert.equal(r.status, 422);
});

test('dashboard serves external assets with a strict content security policy', async () => {
  const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
  const page = await fetch(base + '/', { headers: { authorization: auth } });
  assert.equal(page.status, 200);
  const policy = page.headers.get('content-security-policy') || '';
  assert.match(policy, /style-src 'self'/);
  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(policy, /unsafe-inline/);
  const html = await page.text();
  assert.match(html, /href="\/dashboard\.css"/);
  assert.match(html, /src="\/dashboard\.js"/);
  const css = await fetch(base + '/dashboard.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') || '', /text\/css/);
  assert.match(await css.text(), /color-scheme:dark/);
  const js = await fetch(base + '/dashboard.js');
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type') || '', /javascript/);
  const script = await js.text();
  assert.ok(script.includes('setInterval(load,10000)'));
  assert.ok(script.includes("fetch('/api/databases'"));
  assert.ok(script.includes('renderDatabases'));
  assert.ok(script.includes('activeAlerts'));
});

test('ingest rejects oversized metric labels and invalid timestamps', async () => {
  const auth = 'Bearer ' + token;
  for (const payload of [
    { projectId:'demo-app', service:'x'.repeat(129), type:'counter', name:'requests', value:1 },
    { projectId:'demo-app', service:'api', type:'counter', name:'x'.repeat(129), value:1 },
    { projectId:'demo-app', service:'api', type:'counter', name:'requests', value:1, timestamp:Date.now()+600000 }
  ]) {
    const r = await fetch(base + '/api/ingest', {
      method:'POST',
      headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',authorization:auth},
      body:JSON.stringify(payload)
    });
    assert.equal(r.status, 422);
  }
});


test('summary calculates latency observations and availability samples', async () => {
  const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
  const metrics = [
    {projectId:'demo-app',service:'metrics-api',type:'histogram',name:'http.duration',value:10},
    {projectId:'demo-app',service:'metrics-api',type:'histogram',name:'http.duration',value:20},
    {projectId:'demo-app',service:'metrics-api',type:'histogram',name:'http.duration',value:30},
    {projectId:'demo-app',service:'metrics-api',type:'histogram',name:'http.duration',value:40},
    {projectId:'demo-app',service:'metrics-api',type:'histogram',name:'http.duration',value:50},
    {projectId:'demo-app',service:'metrics-api',type:'availability',name:'service.up',value:1},
    {projectId:'demo-app',service:'metrics-api',type:'availability',name:'service.up',value:1},
    {projectId:'demo-app',service:'metrics-api',type:'availability',name:'service.up',value:0}
  ];
  const ing = await fetch(base + '/api/ingest', {
    method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',authorization:'Bearer '+token},
    body:JSON.stringify({metrics})
  });
  assert.equal(ing.status,202);
  const r=await fetch(base+'/api/summary',{headers:{authorization:auth}});
  const data=await r.json();
  const p=data.projects.find(x=>x.service==='metrics-api');
  assert.equal(p.latencyCount,5);
  assert.equal(p.latencyAvgMs,30);
  assert.equal(p.latencyP95Ms,50);
  assert.equal(p.availabilityCount,3);
  assert.ok(Math.abs(p.availabilityPercent-(200/3)) < 1e-9);
});

test('project token cannot ingest for another project and mixed batches are atomic', async () => {
  const beforeAuth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
  const beforeResponse = await fetch(base + '/api/summary', { headers:{authorization:beforeAuth} });
  const before = await beforeResponse.json();
  const forged = await fetch(base + '/api/ingest', {
    method:'POST',
    headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',authorization:'Bearer '+token},
    body:JSON.stringify({projectId:'other-project',service:'api',type:'counter',name:'requests',value:99})
  });
  assert.equal(forged.status,401);
  const mixed = await fetch(base + '/api/ingest', {
    method:'POST',
    headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',authorization:'Bearer '+token},
    body:JSON.stringify({metrics:[
      {projectId:'demo-app',service:'atomic-check',type:'counter',name:'requests',value:1},
      {projectId:'other-project',service:'atomic-check',type:'counter',name:'requests',value:1}
    ]})
  });
  assert.equal(mixed.status,401);
  const afterResponse = await fetch(base + '/api/summary', { headers:{authorization:beforeAuth} });
  const after = await afterResponse.json();
  assert.equal(after.totals.requests,before.totals.requests);
  assert.equal(after.projects.some(p=>p.service==='atomic-check'),false);
});

test('project read APIs expose only the project bound to the bearer token', async () => {
  const sendMetric = (projectId, authToken, value) => fetch(base + '/api/ingest', {
    method:'POST',
    headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',authorization:'Bearer '+authToken},
    body:JSON.stringify({projectId,service:'private-api',type:'counter',name:'requests',value})
  });
  assert.equal((await sendMetric('other-app',secondToken,7)).status,202);
  const ownSummary = await fetch(base+'/api/project/summary',{headers:{authorization:'Bearer '+token}});
  assert.equal(ownSummary.status,200);
  const own = await ownSummary.json();
  assert.equal(own.projects.some(p=>p.projectId==='other-app'),false);
  assert.equal(own.projects.some(p=>p.organizationId==='org-demo'),true);
  const otherSummary = await fetch(base+'/api/project/summary',{headers:{authorization:'Bearer '+secondToken}});
  assert.equal(otherSummary.status,200);
  const other = await otherSummary.json();
  assert.equal(other.totals.requests,7);
  assert.equal(other.projects[0].projectId,'other-app');
  assert.equal(other.projects[0].organizationId,'org-other');
  const ownEvents = await fetch(base+'/api/project/events',{headers:{authorization:'Bearer '+token}});
  assert.equal(ownEvents.status,200);
  assert.equal((await ownEvents.json()).events.some(e=>e.projectId==='other-app'),false);
  assert.equal((await fetch(base+'/api/project/summary')).status,401);
});

test('project database API requires a token and never lists unscoped database targets', async () => {
  assert.equal((await fetch(base+'/api/project/databases')).status,401);
  const response = await fetch(base+'/api/project/databases',{headers:{authorization:'Bearer '+token}});
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).databases,[]);
  const detail = await fetch(base+'/api/project/databases/not-owned',{headers:{authorization:'Bearer '+token}});
  assert.equal(detail.status,404);
});

test('database monitoring API is protected and returns an empty list when unconfigured', async () => {
  const denied = await fetch(base + '/api/databases');
  assert.equal(denied.status, 401);
  const auth = 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
  const list = await fetch(base + '/api/databases', {headers:{authorization:auth}});
  assert.equal(list.status, 200);
  assert.deepEqual((await list.json()).databases, []);
  const missing = await fetch(base + '/api/databases/unknown', {headers:{authorization:auth}});
  assert.equal(missing.status, 404);
});

test('dashboard RBAC scopes monitoring reads to the authenticated organization', async () => {
  const send = (projectId, authToken) => fetch(base+'/api/ingest',{
    method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',authorization:'Bearer '+authToken},
    body:JSON.stringify({projectId,service:'tenant-isolation',type:'counter',name:'requests',value:1})
  });
  assert.equal((await send('demo-app',token)).status,202);
  assert.equal((await send('other-app',secondToken)).status,202);
  const basicFor=(name,pw)=>'Basic '+Buffer.from(name+':'+pw).toString('base64');
  const own=await fetch(base+'/api/summary',{headers:{authorization:basicFor('tenant_viewer','tenant-viewer-password-long')}});
  assert.equal(own.status,200);
  const ownData=await own.json();
  assert.equal(ownData.projects.some(p=>p.organizationId==='org-other'),false);
  assert.equal(ownData.projects.some(p=>p.organizationId==='org-demo'),true);
  const other=await fetch(base+'/api/summary',{headers:{authorization:basicFor('other_admin','other-admin-password-long')}});
  assert.equal(other.status,200);
  const otherData=await other.json();
  assert.equal(otherData.projects.some(p=>p.organizationId==='org-demo'),false);
  assert.equal(otherData.projects.some(p=>p.organizationId==='org-other'),true);
  const events=await fetch(base+'/api/events',{headers:{authorization:basicFor('tenant_viewer','tenant-viewer-password-long')}});
  assert.equal((await events.json()).events.every(e=>e.organizationId==='org-demo'),true);
});

test('dashboard session login, identity, and logout lifecycle',async()=>{
 const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin'},body:JSON.stringify({username:'tenant_viewer',password:'tenant-viewer-password-long'})});
 assert.equal(login.status,200);
 const data=await login.json();assert.equal(data.authenticated,true);assert.equal(data.user.organizationId,'org-demo');assert.equal(data.user.role,'viewer');
 const cookie=login.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);
 const me=await fetch(base+'/api/auth/me',{headers:{cookie}});assert.equal(me.status,200);assert.equal((await me.json()).user.username,'tenant_viewer');
 const summary=await fetch(base+'/api/summary',{headers:{cookie}});assert.equal(summary.status,200);
 const logout=await fetch(base+'/api/auth/logout',{method:'POST',headers:{cookie,origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin'}});assert.equal(logout.status,200);
 const denied=await fetch(base+'/api/auth/me',{headers:{cookie}});assert.equal(denied.status,401);
});
test('dashboard session login rejects invalid credentials',async()=>{
 const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin'},body:JSON.stringify({username:'tenant_viewer',password:'wrong-password'})});
 assert.equal(response.status,401);
});


test('logout-all revokes every active session for the current user',async()=>{
 const login=()=>fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin'},body:JSON.stringify({username:'tenant_viewer',password:'tenant-viewer-password-long'})});
 const first=await login(),second=await login();const cookie1=first.headers.get('set-cookie'),cookie2=second.headers.get('set-cookie');
 const response=await fetch(base+'/api/auth/logout-all',{method:'POST',headers:{cookie:cookie1,origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin'}});assert.equal(response.status,200);
 assert.equal((await fetch(base+'/api/auth/me',{headers:{cookie:cookie1}})).status,401);
 assert.equal((await fetch(base+'/api/auth/me',{headers:{cookie:cookie2}})).status,401);
});
test('session logout rejects cross-site requests',async()=>{
 const login=await fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin'},body:JSON.stringify({username:'tenant_viewer',password:'tenant-viewer-password-long'})});
 const response=await fetch(base+'/api/auth/logout',{method:'POST',headers:{cookie:login.headers.get('set-cookie'),origin:'https://attacker.example','sec-fetch-site':'cross-site'}});assert.equal(response.status,403);
});
test('login throttles repeated attempts',async()=>{
 const attempts=[];for(let i=0;i<7;i++)attempts.push(await fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin'},body:JSON.stringify({username:'rate_test_user',password:'incorrect-password'})}));
 assert.equal(attempts[5].status,429);assert.match(attempts[5].headers.get('retry-after')||'',/^\d+$/);
});

test('login rejects cross-site requests before credential processing',async()=>{
 const response=await fetch(base+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin:'https://'+new URL(base).host,'sec-fetch-site':'same-origin',origin:'https://attacker.example','sec-fetch-site':'cross-site'},body:JSON.stringify({username:'tenant_viewer',password:'tenant-viewer-password-long'})});
 assert.equal(response.status,403);
});

test('browser login page and its assets are available without a session',async()=>{
 const page=await fetch(base+'/login');assert.equal(page.status,200);assert.match(page.headers.get('content-security-policy')||'',/default-src 'self'/);assert.match(await page.text(),/loginForm/);
 const css=await fetch(base+'/login.css');assert.equal(css.status,200);assert.match(css.headers.get('content-type')||'',/text\/css/);
 const js=await fetch(base+'/login.js');assert.equal(js.status,200);assert.match(await js.text(),/api\/auth\/login/);
});
test('dashboard API returns JSON 401 without triggering browser Basic Auth prompt',async()=>{
 const response=await fetch(base+'/api/summary');assert.equal(response.status,401);assert.equal(response.headers.get('www-authenticate'),null);
});

test('readiness endpoint reports initialized local metrics storage',async()=>{
 const response=await fetch(base+'/api/ready');assert.equal(response.status,200);const data=await response.json();assert.equal(data.status,'ready');assert.equal(data.storage,'local-file');assert.equal(data.metricsLoaded,true);
});
test('HTTP responses include baseline browser security headers',async()=>{
 const response=await fetch(base+'/api/health');assert.equal(response.headers.get('x-frame-options'),'DENY');assert.equal(response.headers.get('x-content-type-options'),'nosniff');assert.equal(response.headers.get('referrer-policy'),'no-referrer');
});

test('ingest evaluates metric alert rules and exposes active alerts to authorized dashboard users',async()=>{
 const response=await fetch(base+'/api/ingest',{method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({projectId:'demo-app',service:'api',name:'error-rate',type:'gauge',value:9})});assert.equal(response.status,202);
 const alerts=await fetch(base+'/api/alerts',{headers:{authorization:'Basic '+Buffer.from(user+':'+password).toString('base64')}});assert.equal(alerts.status,200);const data=await alerts.json();assert.equal(data.alerts.some(a=>a.ruleId==='errors-high'&&a.status==='firing'),true);
});
