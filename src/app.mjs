import './load-env.mjs';
import http from 'node:http';
import { normalizeProjectTokens, authenticateProjectToken } from './project-auth.mjs';
import { normalizeDashboardUsers, authenticateDashboardUser, hasPermission, scopeToUserOrganization } from './rbac.mjs';
import { createSessionStore } from './session-store.mjs';
import { validateDatabaseTargets, createDatabaseMonitor, createDatabaseWebhookNotifier, collectPostgresMetrics } from './database-monitor.mjs';
import { createMysqlAdapter } from './mysql-monitor.mjs';
import { createMongoAdapter } from './mongodb-monitor.mjs';
import { createDatabaseHistoryStore } from './database-history-store.mjs';
import { createMetricsStore } from './metrics-store.mjs';
import { createMetricAlertEngine } from './metric-alerts.mjs';

const port = Number(process.env.PORT || 4100);
const user = process.env.DASHBOARD_USER || 'operator';
const pass = process.env.DASHBOARD_PASSWORD || '';
const tokens = normalizeProjectTokens(process.env.PROJECT_TOKENS || '{}');
const dashboardUsers = normalizeDashboardUsers(process.env.DASHBOARD_USERS || '{}', { username:user, password:pass });
const sessions = createSessionStore({ttlMs:Number(process.env.DASHBOARD_SESSION_TTL_MS)||8*60*60*1000,secure:process.env.NODE_ENV==='production'});
const loginAttempts = new Map();
function loginRateLimit(req, username) {
  const now=Date.now(), windowMs=15*60*1000, limit=5;
  const ip=String(req.socket.remoteAddress||'unknown').slice(0,80);
  const key=ip+'|'+String(username||'').toLowerCase().slice(0,64);
  let entry=loginAttempts.get(key);
  if(!entry||now-entry.startedAt>=windowMs){entry={startedAt:now,count:0};loginAttempts.set(key,entry);}
  if(entry.count>=limit)return Math.max(1,Math.ceil((windowMs-(now-entry.startedAt))/1000));
  entry.count++;
  if(loginAttempts.size>10000){for(const [k,v] of loginAttempts)if(now-v.startedAt>=windowMs)loginAttempts.delete(k);while(loginAttempts.size>10000)loginAttempts.delete(loginAttempts.keys().next().value);}
  return 0;
}
function sameOriginRequest(req) {
  const site=String(req.headers['sec-fetch-site']||'').toLowerCase();
  if(site==='cross-site')return false;
  const origin=req.headers.origin;
  if(!origin)return site==='same-origin'||site==='none';
  try {const parsed=new URL(origin);return parsed.host===req.headers.host&&(process.env.NODE_ENV!=='production'||parsed.protocol==='https:');} catch{return false;}
}
if (process.env.NODE_ENV === 'production') {
  const configuredTokens = Object.values(tokens);
  const configuredDashboardUsers = Object.values(dashboardUsers);
  const legacyCredentialsValid = user !== 'operator' && pass.length >= 16;
  const dashboardUsersValid = configuredDashboardUsers.length > 0 &&
    configuredDashboardUsers.every(account => account.password.length >= 16);
  if ((!legacyCredentialsValid && !dashboardUsersValid) || configuredTokens.length === 0 ||
      configuredTokens.some(project => project.token.length < 24)) {
    throw new Error('Production startup blocked: configure DASHBOARD_USERS with strong passwords (or legacy DASHBOARD_USER/DASHBOARD_PASSWORD) and PROJECT_TOKENS with tokens of at least 24 characters.');
  }
}
const databaseTargets = validateDatabaseTargets(process.env.DATABASE_MONITORS || []);
let databaseMonitor = null;
if (databaseTargets.length) {
  const adapters = {};
  if (databaseTargets.some(target => target.engine === 'postgresql')) {
    const { Pool } = await import('pg');
    adapters.postgresql = {
      createPool: target => new Pool({connectionString:target.connectionString,max:2,connectionTimeoutMillis:5000,idleTimeoutMillis:10000,statement_timeout:5000}),
      collect: collectPostgresMetrics
    };
  }
  if (databaseTargets.some(target => target.engine === 'mysql' || target.engine === 'mariadb')) {
    const mysql2 = await import('mysql2/promise');
    const adapter = createMysqlAdapter(mysql2.createPool);
    adapters.mysql = adapter;
    adapters.mariadb = adapter;
  }
  if (databaseTargets.some(target => target.engine === 'mongodb')) {
    const mongodb = await import('mongodb');
    adapters.mongodb = createMongoAdapter(mongodb.MongoClient);
  }
  const historyStore = createDatabaseHistoryStore(process.env.DATABASE_HISTORY_FILE || './data/database-history.json');
  const notifier = process.env.DATABASE_ALERT_WEBHOOK_URL ? createDatabaseWebhookNotifier(process.env.DATABASE_ALERT_WEBHOOK_URL) : null;
  databaseMonitor = createDatabaseMonitor(databaseTargets, adapters, historyStore, notifier);
  await databaseMonitor.start();
}
const metricsStore = createMetricsStore(process.env.METRICS_STORE_FILE || './data/metrics-store.json');
const restoredMetrics = await metricsStore.load();
const points = restoredMetrics.points;
const events = restoredMetrics.events;
const metricAlerts = createMetricAlertEngine(process.env.METRIC_ALERT_RULES || '[]',restoredMetrics.alerts || []);
const dashboardCss = ":root{color-scheme:dark;--bg:#09111f;--panel:#111e32;--panel2:#152640;--line:#263b59;--muted:#9aabc3;--text:#edf4ff;--mint:#67d9c4;--green:#65dda5;--red:#ff7185;--amber:#ffd27a}\n*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 80% -20%,#1b3452 0,transparent 38%),var(--bg);color:var(--text);font:15px system-ui,-apple-system,sans-serif}\nheader{padding:22px max(5%,calc((100% - 1180px)/2));border-bottom:1px solid var(--line);background:#101d30eF;display:flex;align-items:center;justify-content:space-between;gap:16px}\n.brand h1{margin:0;color:var(--mint);font-size:clamp(25px,4vw,36px)}.brand p{margin:5px 0 0;color:var(--muted)}\n.live{display:flex;align-items:center;gap:8px;color:var(--green);font-size:13px}.dot{width:9px;height:9px;background:var(--green);border-radius:50%;box-shadow:0 0 12px var(--green)}\nmain{max-width:1180px;margin:auto;padding:25px 5% 50px}.actions{display:flex;gap:8px;flex-wrap:wrap}.topline{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}.topline h2{margin:0;font-size:21px}.muted{color:var(--muted)}button,input{font:inherit}button{background:var(--mint);color:#06201d;border:0;border-radius:10px;padding:10px 16px;font-weight:700;cursor:pointer}button:active{transform:scale(.98)}button.secondary{background:var(--panel2);border:1px solid var(--line);color:var(--text)}\n.grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px}.card{background:linear-gradient(145deg,#162741,#101c30);border:1px solid var(--line);border-radius:16px;padding:18px;min-width:0;box-shadow:0 8px 28px #0002}.metric-label{color:var(--muted);font-size:14px}.metric-value{font-size:clamp(27px,4vw,36px);font-weight:750;margin-top:9px;direction:ltr;text-align:right}.metric-foot{font-size:12px;color:var(--muted);margin-top:5px}.green{color:var(--green)}.red{color:var(--red)}.amber{color:var(--amber)}\n.section{margin-top:20px}.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}.section h2{font-size:18px;margin:0}.search{width:min(100%,260px);background:#0b1729;border:1px solid var(--line);color:var(--text);padding:10px 12px;border-radius:9px;outline:none}.search:focus{border-color:var(--mint)}\n.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;min-width:560px}th,td{text-align:right;padding:13px 10px;border-bottom:1px solid #263750}th{font-size:12px;color:var(--muted);font-weight:600}td{font-size:14px}.pill{display:inline-block;padding:4px 9px;border-radius:30px;font-size:12px;background:#193a35;color:var(--green)}.pill.stale{background:#49351c;color:var(--amber)}.empty{text-align:center;padding:26px;color:var(--muted)}\n.events{display:grid;gap:9px}.event{display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--line);border-radius:11px;background:#0e1a2c}.event-mark{width:9px;height:9px;flex:none;border-radius:50%;background:var(--mint)}.event-main{min-width:0;flex:1}.event-title{overflow-wrap:anywhere}.event-meta{font-size:12px;color:var(--muted);margin-top:3px}.footer{margin-top:22px;text-align:center;color:var(--muted);font-size:12px}\n@media(max-width:900px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}header{align-items:flex-start}.live{white-space:nowrap}main{padding-top:19px}.card{padding:15px}}\n@media(max-width:390px){.grid{gap:9px}.metric-value{font-size:25px}.card{padding:12px}.brand p{font-size:12px}}\n\n.alert-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}.metric-alert{padding:13px;border:1px solid var(--line);border-radius:11px;background:#241b22;display:grid;gap:7px}.alert-title{overflow-wrap:anywhere}.alert-value{font-size:13px;color:var(--amber)}.alert-critical{background:#51222b;color:#ffd5dc}.db-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px}.database-card{min-width:0;padding:14px;border:1px solid var(--line);border-radius:12px;background:#0e1a2c}.database-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:12px}.database-name{font-weight:700;overflow-wrap:anywhere}.database-metrics{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}.database-metric{display:grid;gap:4px;min-width:0}.database-metric span{font-size:12px;color:var(--muted)}.database-metric strong{font-size:14px;overflow-wrap:anywhere}.database-error{overflow-wrap:anywhere;font-size:13px}\n@media(max-width:390px){.db-cards{grid-template-columns:1fr}}\n";
const dashboardJs = "const byId = id => document.getElementById(id);\nlet currentProjects = [];\nfunction el(tag, text, cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n}\nfunction ago(ts){if(!ts)return '—';const sec=Math.max(0,Math.floor((Date.now()-new Date(ts).getTime())/1000));if(sec<60)return 'قبل '+sec+' ثانية';if(sec<3600)return 'قبل '+Math.floor(sec/60)+' دقيقة';return 'قبل '+Math.floor(sec/3600)+' ساعة'}\nfunction renderProjects(){const q=byId('filter').value.trim().toLowerCase();const rows=byId('projectRows');rows.replaceChildren();const list=currentProjects.filter(p=>(p.projectId+' '+p.service).toLowerCase().includes(q));if(!list.length){const tr=el('tr');const td=el('td','لا توجد خدمات مطابقة','empty');td.colSpan=8;tr.append(td);rows.append(tr);return}for(const p of list){const tr=el('tr');[p.projectId,p.service,String(p.requests),String(p.errors),p.latencyCount ? p.latencyAvgMs.toFixed(1)+' / '+p.latencyP95Ms.toFixed(1)+' ms' : '—',p.availabilityCount ? p.availabilityPercent.toFixed(1)+'%' : '—',ago(p.lastSeen)].forEach(v=>tr.append(el('td',v)));const td=el('td');td.append(el('span',p.status==='healthy'?'متصل':'متوقف عن الإرسال',p.status==='healthy'?'pill':'pill stale'));tr.append(td);rows.append(tr)}}\nfunction renderEvents(items){const root=byId('eventList');root.replaceChildren();if(!items.length){root.append(el('div','لا توجد أحداث بعد','empty'));return}for(const e of items.slice(0,12)){const item=el('div',undefined,'event');item.append(el('i',undefined,'event-mark'));const main=el('div',undefined,'event-main');main.append(el('div',e.projectId+' · '+e.service+' · '+e.name,'event-title'));main.append(el('div',new Date(e.timestamp).toLocaleString('ar')+' — '+e.type+' — '+e.value,'event-meta'));item.append(main);root.append(item)}}\nfunction renderDatabases(items){const root=byId('databaseCards');root.replaceChildren();if(!items.length){root.append(el('div','لم تتم إضافة اتصالات قواعد بيانات بعد. أضف DATABASE_MONITORS في إعدادات الخادم.','empty'));return}for(const db of items){const card=el('article',undefined,'database-card');const head=el('div',undefined,'database-card-head');const title=el('div',db.name+' · '+db.engine,'database-name');head.append(title,el('span',db.status==='healthy'?'سليمة':db.status==='disconnected'?'منقطعة':'غير معروفة',db.status==='healthy'?'pill':db.status==='disconnected'?'pill stale':'pill'));card.append(head);const metrics=el('div',undefined,'database-metrics');const values=[['حجم القاعدة',db.databaseSizeBytes==null?'—':formatBytes(db.databaseSizeBytes)],['الاتصالات',db.totalConnections==null?'—':String(db.totalConnections)+' / '+(db.maxConnections??'—')],['النشطة',db.activeConnections??'—'],['زمن الفحص',db.connectionMs==null?'—':db.connectionMs+' ms'],['نمو التخزين',db.databaseSizeGrowthBytesPerHour==null?'—':formatBytes(db.databaseSizeGrowthBytesPerHour)+'/ساعة'],['آخر فحص',ago(db.checkedAt)]];for(const [label,value] of values){const cell=el('div',undefined,'database-metric');cell.append(el('span',label),el('strong',String(value)));metrics.append(cell)}card.append(metrics);if(db.error)card.append(el('p','خطأ الاتصال: '+db.error,'red database-error'));if(db.activeAlerts?.length){const alerts=el('div',undefined,'db-alerts');alerts.append(el('strong','تنبيهات نشطة ('+db.activeAlerts.length+')'));for(const alert of db.activeAlerts)alerts.append(el('div',alert.message||alert.code,'red'));card.append(alerts)}root.append(card)}}\nfunction renderAlerts(items){const root=byId('metricAlerts');root.replaceChildren();if(!items.length){root.append(el('div','لا توجد تنبيهات نشطة حالياً','empty'));return}for(const alert of items){const card=el('article',undefined,'metric-alert');card.append(el('strong',alert.message||alert.ruleId,'alert-title'));card.append(el('div',alert.projectId+' · '+alert.service+' · '+alert.metricName,'event-meta'));card.append(el('div','القيمة: '+alert.value+' · الحد: '+alert.operator+' '+alert.threshold,'alert-value'));card.append(el('span',alert.severity==='critical'?'حرج':alert.severity==='warning'?'تحذير':'معلومات',alert.severity==='critical'?'pill alert-critical':'pill stale'));root.append(card)}}\nfunction formatBytes(value){if(!Number.isFinite(Number(value)))return '—';let n=Number(value),unit='B';for(const u of ['KB','MB','GB','TB']){if(Math.abs(n)<1024)break;n/=1024;unit=u}return n.toFixed(1)+' '+unit}\nasync function load(){const btn=byId('refresh');btn.disabled=true;try{const [sr,er,dr,ar]=await Promise.all([fetch('/api/summary',{cache:'no-store'}),fetch('/api/events',{cache:'no-store'}),fetch('/api/databases',{cache:'no-store'}),fetch('/api/alerts',{cache:'no-store'})]);if([sr,er,dr,ar].some(r=>r.status===401)){window.location.replace('/login');return}if(!sr.ok||!er.ok||!dr.ok||!ar.ok)throw Error('تعذر تحميل بيانات المراقبة');const data=await sr.json(),ev=await er.json(),db=await dr.json(),alerts=await ar.json();byId('services').textContent=data.totals.services;byId('requests').textContent=data.totals.requests;byId('errors').textContent=data.totals.errors;byId('eventCount').textContent=ev.events.length;byId('healthy').textContent=data.totals.healthy;byId('stale').textContent=data.totals.stale;currentProjects=data.projects;renderProjects();renderEvents(ev.events);renderDatabases(db.databases||[]);renderAlerts(alerts.alerts||[]);byId('updated').textContent='آخر تحديث: '+new Date().toLocaleTimeString('ar');}catch(err){byId('updated').textContent='تعذر تحديث البيانات — تحقق من اتصال الخادم';}finally{btn.disabled=false}}\nbyId('refresh').addEventListener('click',load);byId('filter').addEventListener('input',renderProjects);byId('logout').addEventListener('click',async()=>{try{await fetch('/api/auth/logout',{method:'POST',credentials:'same-origin'});}finally{window.location.replace('/login');}});byId('export').addEventListener('click',()=>{const rows=[['project','service','requests','errors','latencyAvgMs','latencyP95Ms','availabilityPercent','lastSeen','status'],...currentProjects.map(p=>[p.projectId,p.service,p.requests,p.errors,p.latencyAvgMs??'',p.latencyP95Ms??'',p.availabilityPercent??'',p.lastSeen?new Date(p.lastSeen).toISOString():'',p.status])];const csv='\\uFEFF'+rows.map(r=>r.map(v=>'\"'+String(v).replaceAll('\"','\"\"')+'\"').join(',')).join('\\r\\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='rasid-monitoring.csv';a.click();URL.revokeObjectURL(url)});load();setInterval(load,10000);\n";


const loginCss = `:root{color-scheme:dark;--bg:#09111f;--panel:#14243a;--line:#2a405f;--text:#edf4ff;--muted:#9aabc3;--mint:#67d9c4;--red:#ff7185}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:radial-gradient(circle at 50% 0,#1b3452 0,transparent 45%),var(--bg);color:var(--text);font:15px system-ui,sans-serif}.login{width:min(100%,420px);padding:28px;border:1px solid var(--line);border-radius:18px;background:var(--panel);box-shadow:0 20px 60px #0005}.brand{color:var(--mint);font-size:28px;font-weight:800}.sub{color:var(--muted);margin:6px 0 24px}label{display:block;margin:14px 0 7px;color:var(--muted)}input{width:100%;padding:13px;border:1px solid var(--line);border-radius:10px;background:#0b1729;color:var(--text);font:inherit}input:focus{outline:2px solid var(--mint);outline-offset:1px}button{width:100%;margin-top:20px;padding:13px;border:0;border-radius:10px;background:var(--mint);color:#06201d;font:inherit;font-weight:800}button:disabled{opacity:.6}.error{min-height:22px;margin-top:12px;color:var(--red);font-size:13px}.foot{margin-top:20px;color:var(--muted);font-size:12px;text-align:center}`;
const loginJs = `const form=document.getElementById('loginForm'),status=document.getElementById('status'),button=document.getElementById('submit');form.addEventListener('submit',async event=>{event.preventDefault();button.disabled=true;status.textContent='جارٍ التحقق...';try{const response=await fetch('/api/auth/login',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({username:document.getElementById('username').value.trim(),password:document.getElementById('password').value})});const data=await response.json();if(!response.ok){status.textContent=response.status===429?'محاولات كثيرة. انتظر ثم حاول مجدداً.':'بيانات الدخول غير صحيحة أو الطلب مرفوض.';return}window.location.replace('/');}catch{status.textContent='تعذر الاتصال بالخادم. حاول مجدداً.';}finally{button.disabled=false;}});`;
const loginHtml = String.raw`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#0b1424"><title>تسجيل الدخول | راصد</title><link rel="stylesheet" href="/login.css"></head><body><main class="login"><div class="brand">RASID | راصد</div><p class="sub">تسجيل الدخول إلى مركز مراقبة الأنظمة والخدمات</p><form id="loginForm"><label for="username">اسم المستخدم</label><input id="username" name="username" autocomplete="username" required maxlength="64"><label for="password">كلمة المرور</label><input id="password" name="password" type="password" autocomplete="current-password" required maxlength="1024"><button id="submit" type="submit">دخول إلى لوحة المراقبة</button><div class="error" id="status" role="status" aria-live="polite"></div></form><div class="foot">جلسة آمنة · راصد لمراقبة الأداء والتوافر</div></main><script src="/login.js" defer></script></body></html>`;

const html = String.raw`<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b1424"><title>راصد | مركز المراقبة</title>
<link rel="stylesheet" href="/dashboard.css"></head>
<body>
<header><div class="brand"><h1>RASID <span> | راصد</span></h1><p>مركز مراقبة أداء الأنظمة والخدمات</p></div><div class="actions"><div class="live"><i class="dot"></i><span>الخادم متصل</span></div><button id="logout" class="secondary" type="button">تسجيل الخروج</button></div></header>
<main>
<div class="topline"><div><h2>نظرة عامة</h2><div class="muted" id="updated">جارٍ تحميل المؤشرات...</div></div><div class="actions"><button id="export" class="secondary" type="button">تصدير CSV</button><button id="refresh" class="secondary" type="button">تحديث الآن ↻</button></div></div>
<div class="grid">
<section class="card"><div class="metric-label">المشاريع والخدمات</div><div class="metric-value" id="services">—</div><div class="metric-foot">الخدمات التي أرسلت قياسات</div></section>
<section class="card"><div class="metric-label">إجمالي الطلبات</div><div class="metric-value" id="requests">—</div><div class="metric-foot">الطلبات المسجلة في القياسات</div></section>
<section class="card"><div class="metric-label">الأخطاء</div><div class="metric-value" id="errors">—</div><div class="metric-foot">الأخطاء المرسلة من الخدمات</div></section>
<section class="card"><div class="metric-label">الخدمات المتصلة</div><div class="metric-value green" id="healthy">—</div><div class="metric-foot">ترسل بيانات حديثة</div></section><section class="card"><div class="metric-label">الخدمات المتوقفة</div><div class="metric-value amber" id="stale">—</div><div class="metric-foot">لم ترسل بيانات حديثة</div></section><section class="card"><div class="metric-label">الأحداث المسجلة</div><div class="metric-value" id="eventCount">—</div><div class="metric-foot">آخر الأحداث المستلمة</div></section>
</div>
<section class="section card"><div class="section-head"><h2>قواعد البيانات</h2><span class="muted">فحوص PostgreSQL الدورية</span></div><div id="databaseCards" class="db-cards"><div class="empty">جارٍ تحميل قواعد البيانات...</div></div><div id="databaseHistory" class="events"></div></section>
<section class="section card"><div class="section-head"><h2>تنبيهات الأداء النشطة</h2><span class="muted">قواعد التنبيه المهيأة</span></div><div id="metricAlerts" class="alert-cards"><div class="empty">لا توجد تنبيهات نشطة حالياً</div></div></section>\n<section class="section card"><div class="section-head"><h2>المشاريع والخدمات المراقبة</h2><input id="filter" class="search" type="search" placeholder="ابحث عن مشروع أو خدمة"></div><div class="table-wrap"><table><thead><tr><th>المشروع</th><th>الخدمة</th><th>الطلبات</th><th>الأخطاء</th><th>متوسط / P95 الاستجابة</th><th>التوافر</th><th>آخر اتصال</th><th>الحالة</th></tr></thead><tbody id="projectRows"><tr><td colspan="8" class="empty">جارٍ تحميل البيانات...</td></tr></tbody></table></div></section>
<section class="section card"><div class="section-head"><h2>آخر الأحداث</h2><span class="muted" id="eventHint">تحديث تلقائي كل 10 ثوانٍ</span></div><div class="events" id="eventList"><div class="empty">لا توجد أحداث بعد</div></div></section>
<div class="footer">RASID Observability · نسخة تجريبية 0.3.0 · لا ترسل بيانات حساسة</div>
</main>
<script src="/dashboard.js" defer></script></body></html>`;

function send(res, status, obj) {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(JSON.stringify(obj));
}
function authorized(req) {
  return sessions.read(req.headers.cookie) || authenticateDashboardUser(req.headers.authorization || '', dashboardUsers);
}
function ingestAuth(req) {
  return authenticateProjectToken(req.headers.authorization || '', tokens);
}
function buildSummary(sourcePoints) {
      const map = new Map();
      for (const p of sourcePoints) {
        const k = p.organizationId + ':' + p.projectId + ':' + p.service;
        const o = map.get(k) || {organizationId:p.organizationId,projectId:p.projectId,service:p.service,requests:0,errors:0,lastSeen:0,latencySamples:[],availabilitySamples:[]};
        if (p.type === 'counter') o.requests += p.value;
        if (p.type === 'error') o.errors += p.value;
        // histogram values are individual latency observations in milliseconds.
        if (p.type === 'histogram' && p.value >= 0) o.latencySamples.push(p.value);
        // availability samples use 1 = up and 0 = down.
        if (p.type === 'availability' && (p.value === 0 || p.value === 1)) o.availabilitySamples.push(p.value);
        o.lastSeen = Math.max(o.lastSeen, p.timestamp); map.set(k, o);
      }
      const projects = [...map.values()].map(p => {
        const latency = p.latencySamples.sort((a,b)=>a-b);
        const count = latency.length;
        const p95 = count ? latency[Math.max(0,Math.ceil(count*0.95)-1)] : null;
        const availabilityCount = p.availabilitySamples.length;
        const availabilityPercent = availabilityCount ? p.availabilitySamples.reduce((a,v)=>a+v,0)/availabilityCount*100 : null;
        const {latencySamples,availabilitySamples,...base} = p;
        return {...base,latencyCount:count,latencyAvgMs:count?latency.reduce((a,v)=>a+v,0)/count:null,latencyP95Ms:p95,availabilityCount,availabilityPercent,status:Date.now()-p.lastSeen>120000?'stale':'healthy'};
      });
  return {totals:{services:projects.length,requests:projects.reduce((a,p)=>a+p.requests,0),errors:projects.reduce((a,p)=>a+p.errors,0),healthy:projects.filter(p=>p.status==='healthy').length,stale:projects.filter(p=>p.status==='stale').length},projects};
}

const server = http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options','nosniff');
  res.setHeader('x-frame-options','DENY');
  res.setHeader('referrer-policy','no-referrer');
  res.setHeader('permissions-policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('cross-origin-resource-policy','same-origin');
  if(process.env.NODE_ENV==='production')res.setHeader('strict-transport-security','max-age=31536000; includeSubDomains');
  const u = new URL(req.url, 'http://localhost');
  if (req.method === 'POST' && u.pathname === '/api/auth/login') {
    if(!sameOriginRequest(req))return send(res,403,{error:'CSRF_REJECTED'});
    let raw='';
    for await (const chunk of req) { raw+=chunk; if(raw.length>8192) return send(res,413,{error:'BODY_TOO_LARGE'}); }
    let body; try { body=JSON.parse(raw); } catch { return send(res,400,{error:'INVALID_JSON'}); }
    if(typeof body.username!=='string'||typeof body.password!=='string'||body.username.length>64||body.password.length>1024) return send(res,400,{error:'INVALID_CREDENTIALS'});
    const accountRateAfter=loginRateLimit(req,body.username);
    if(accountRateAfter){res.writeHead(429,{'retry-after':String(accountRateAfter),'cache-control':'no-store'});return res.end(JSON.stringify({error:'LOGIN_RATE_LIMITED'}));}
    const authorization='Basic '+Buffer.from(body.username+':'+body.password).toString('base64');
    const account=authenticateDashboardUser(authorization,dashboardUsers);
    if(!account) return send(res,401,{error:'INVALID_CREDENTIALS'});
    const session=sessions.create(account);
    res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','set-cookie':session.cookie,'x-content-type-options':'nosniff'});
    return res.end(JSON.stringify({authenticated:true,user:{username:account.username,organizationId:account.organizationId,role:account.role,permissions:account.permissions,expiresAt:session.expiresAt}}));
  }
  if (req.method === 'POST' && (u.pathname === '/api/auth/logout' || u.pathname === '/api/auth/logout-all')) {
    const account=authorized(req);
    if(!account)return send(res,401,{error:'UNAUTHENTICATED'});
    if(!sameOriginRequest(req))return send(res,403,{error:'CSRF_REJECTED'});
    if(u.pathname==='/api/auth/logout-all')sessions.revokeUser(account.username);
    else sessions.revoke(req.headers.cookie||'');
    res.writeHead(200,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','set-cookie':sessions.clearCookie(),'x-content-type-options':'nosniff'});
    return res.end(JSON.stringify({authenticated:false}));
  }
  if (req.method === 'GET' && u.pathname === '/api/auth/me') {
    const account=authorized(req);
    if(!account) return send(res,401,{error:'UNAUTHENTICATED'});
    return send(res,200,{authenticated:true,user:{username:account.username,organizationId:account.organizationId,role:account.role,permissions:account.permissions}});
  }
  if (req.method === 'GET' && u.pathname === '/api/health') return send(res, 200, {status:'ok',service:'rasid-observability',version:'0.3.0'});
  if (req.method === 'GET' && u.pathname === '/api/ready') return send(res, 200, {status:'ready',storage:'local-file',metricsLoaded:true,databaseMonitors:databaseTargets.length});
  if (req.method === 'GET' && u.pathname === '/login') {
    if (authorized(req)) { res.writeHead(302,{location:'/','cache-control':'no-store'}); return res.end(); }
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
    return res.end(loginHtml);
  }
  if (req.method === 'GET' && u.pathname === '/login.css') { res.writeHead(200,{'content-type':'text/css; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}); return res.end(loginCss); }
  if (req.method === 'GET' && u.pathname === '/login.js') { res.writeHead(200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}); return res.end(loginJs); }
  if (req.method === 'GET' && u.pathname === '/dashboard.css') {
    res.writeHead(200, {'content-type':'text/css; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
    return res.end(dashboardCss);
  }
  if (req.method === 'GET' && u.pathname === '/dashboard.js') {
    res.writeHead(200, {'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
    return res.end(dashboardJs);
  }
  if (req.method === 'POST' && u.pathname === '/api/ingest') {
    let raw = '';
    for await (const c of req) { raw += c; if (raw.length > 32768) return send(res, 413, {error:'BODY_TOO_LARGE'}); }
    let body; try { body = JSON.parse(raw); } catch { return send(res, 400, {error:'INVALID_JSON'}); }
    const batch = Array.isArray(body.metrics) ? body.metrics : [body];
    if (!batch.length || batch.length > 100) return send(res, 400, {error:'INVALID_BATCH_SIZE'});
    const project = ingestAuth(req);
    if (!project) return send(res, 401, {error:'UNAUTHORIZED_PROJECT'});
    for (const m of batch) {
      if (!m || typeof m.projectId !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,63}$/.test(m.projectId) || m.projectId !== project.projectId) return send(res, 401, {error:'UNAUTHORIZED_PROJECT'});
      if (typeof m.service !== 'string' || !m.service.trim() || m.service.length > 128 || typeof m.name !== 'string' || !m.name.trim() || m.name.length > 128 || typeof m.value !== 'number' || !Number.isFinite(m.value) || (m.timestamp !== undefined && (typeof m.timestamp !== 'number' || !Number.isFinite(m.timestamp) || m.timestamp < 0 || m.timestamp > Date.now() + 300000)) || !['counter','gauge','histogram','error','availability'].includes(m.type)) return send(res, 422, {error:'INVALID_METRIC'});
    }
    const accepted = batch.map(m => ({projectId:m.projectId,service:m.service.trim(),name:m.name.trim(),type:m.type,value:m.value,organizationId:project.organizationId,timestamp:Number(m.timestamp)||Date.now(),...(typeof m.unit==='string'?{unit:m.unit.slice(0,32)}:{}),...(typeof m.environment==='string'?{environment:m.environment.slice(0,32)}:{})}));
    const previousAlerts = metricAlerts.list();
    const alertChanges = metricAlerts.evaluate(accepted);
    const nextPoints = [...points,...accepted].slice(-5000);
    const alertEvents = alertChanges.map(alert => ({projectId:alert.projectId,service:alert.service,name:alert.ruleId,type:alert.eventType,value:alert.value,timestamp:alert.timestamp,organizationId:alert.organizationId,severity:alert.severity}));
    const nextEvents = [...alertEvents,...accepted.slice().reverse(),...events].slice(0,200);
    try { await metricsStore.save({points:nextPoints,events:nextEvents,alerts:metricAlerts.list()}); }
    catch { metricAlerts.restore(previousAlerts); return send(res,503,{error:'METRICS_STORAGE_UNAVAILABLE'}); }
    points.splice(0,points.length,...nextPoints);
    events.splice(0,events.length,...nextEvents);
    return send(res, 202, {accepted:batch.length});
  }
  if (req.method === 'GET' && (u.pathname === '/api/project/databases' || u.pathname.startsWith('/api/project/databases/'))) {
    const project = ingestAuth(req);
    if (!project) return send(res, 401, {error:'UNAUTHORIZED_PROJECT'});
    const scoped = (databaseMonitor?.list() || []).filter(db => db.projectId === project.projectId && db.organizationId === project.organizationId);
    if (u.pathname === '/api/project/databases') return send(res, 200, {databases:scoped});
    const databaseId = u.pathname.slice('/api/project/databases/'.length);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(databaseId)) return send(res, 404, {error:'DATABASE_NOT_FOUND'});
    if (!scoped.some(db => db.id === databaseId)) return send(res, 404, {error:'DATABASE_NOT_FOUND'});
    return send(res, 200, databaseMonitor.get(databaseId));
  }
  if (req.method === 'GET' && (u.pathname === '/api/project/summary' || u.pathname === '/api/project/events')) {
    const project = ingestAuth(req);
    if (!project) return send(res, 401, {error:'UNAUTHORIZED_PROJECT'});
    if (u.pathname === '/api/project/summary') {
      return send(res, 200, buildSummary(points.filter(p => p.projectId === project.projectId && p.organizationId === project.organizationId)));
    }
    return send(res, 200, {events:events.filter(e => e.projectId === project.projectId && e.organizationId === project.organizationId)});
  }
  if (req.method === 'GET' && u.pathname.startsWith('/api/')) {
    const dashboardUser = authorized(req);
    if (!dashboardUser) return send(res,401,{error:'UNAUTHENTICATED'});
    if (!hasPermission(dashboardUser,'monitoring.read')) return send(res,403,{error:'FORBIDDEN'});
    if (u.pathname === '/api/events') return send(res, 200, {events:scopeToUserOrganization(dashboardUser,events)});
    if (u.pathname === '/api/alerts') { if (!hasPermission(dashboardUser,'alerts.read')) return send(res,403,{error:'FORBIDDEN'}); return send(res,200,{alerts:scopeToUserOrganization(dashboardUser,metricAlerts.list())}); }
    if (u.pathname === '/api/databases') { if (!hasPermission(dashboardUser,'databases.read')) return send(res,403,{error:'FORBIDDEN'}); return send(res, 200, { databases: scopeToUserOrganization(dashboardUser,databaseMonitor ? databaseMonitor.list() : []) }); }
    const databasePrefix = '/api/databases/';
    const databaseId = u.pathname.startsWith(databasePrefix) ? u.pathname.slice(databasePrefix.length) : '';
    if (databaseId) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(databaseId)) return send(res, 404, {error:'DATABASE_NOT_FOUND'});
      if (!hasPermission(dashboardUser,'databases.read')) return send(res,403,{error:'FORBIDDEN'});
      const database = databaseMonitor?.get(databaseId);
      return database && scopeToUserOrganization(dashboardUser,[database]).length ? send(res, 200, database) : send(res, 404, {error:'DATABASE_NOT_FOUND'});
    }
    if (u.pathname === '/api/summary') return send(res, 200, buildSummary(scopeToUserOrganization(dashboardUser,points)));
    return send(res, 404, {error:'NOT_FOUND'});
  }
  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
    if (!authorized(req)) { res.writeHead(302, {'location':'/login','cache-control':'no-store'}); return res.end(); }
    res.writeHead(200, {'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
    return res.end(html);
  }
  return send(res, 404, {error:'NOT_FOUND'});
});
server.requestTimeout=15000;
server.headersTimeout=10000;
server.keepAliveTimeout=5000;
server.maxHeadersCount=50;
server.maxRequestsPerSocket=1000;
server.listen(port, '0.0.0.0', () => console.log('RASID listening on ' + port));
async function shutdown() {
  server.close(async () => {
    if (databaseMonitor) await databaseMonitor.close();
    process.exit(0);
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
