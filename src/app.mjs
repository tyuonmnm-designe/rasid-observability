import http from 'node:http';
import crypto from 'node:crypto';
import { validateDatabaseTargets, createDatabaseMonitor } from './database-monitor.mjs';

const port = Number(process.env.PORT || 4100);
const user = process.env.DASHBOARD_USER || 'operator';
const pass = process.env.DASHBOARD_PASSWORD || '';
const tokens = JSON.parse(process.env.PROJECT_TOKENS || '{}');
if (process.env.NODE_ENV === 'production') {
  const configuredTokens = Object.values(tokens);
  if (user === 'operator' || pass.length < 16 || configuredTokens.length === 0 ||
      configuredTokens.some(token => typeof token !== 'string' || token.length < 24)) {
    throw new Error('Production startup blocked: configure DASHBOARD_USER, a DASHBOARD_PASSWORD of at least 16 characters, and PROJECT_TOKENS with tokens of at least 24 characters.');
  }
}
const databaseTargets = validateDatabaseTargets(process.env.DATABASE_MONITORS || []);
let databaseMonitor = null;
if (databaseTargets.length) {
  const { Pool } = await import('pg');
  databaseMonitor = createDatabaseMonitor(databaseTargets, Pool);
  await databaseMonitor.start();
}
const points = [];
const events = [];
const dashboardCss = ":root{color-scheme:dark;--bg:#09111f;--panel:#111e32;--panel2:#152640;--line:#263b59;--muted:#9aabc3;--text:#edf4ff;--mint:#67d9c4;--green:#65dda5;--red:#ff7185;--amber:#ffd27a}\n*{box-sizing:border-box}body{margin:0;background:radial-gradient(circle at 80% -20%,#1b3452 0,transparent 38%),var(--bg);color:var(--text);font:15px system-ui,-apple-system,sans-serif}\nheader{padding:22px max(5%,calc((100% - 1180px)/2));border-bottom:1px solid var(--line);background:#101d30eF;display:flex;align-items:center;justify-content:space-between;gap:16px}\n.brand h1{margin:0;color:var(--mint);font-size:clamp(25px,4vw,36px)}.brand p{margin:5px 0 0;color:var(--muted)}\n.live{display:flex;align-items:center;gap:8px;color:var(--green);font-size:13px}.dot{width:9px;height:9px;background:var(--green);border-radius:50%;box-shadow:0 0 12px var(--green)}\nmain{max-width:1180px;margin:auto;padding:25px 5% 50px}.actions{display:flex;gap:8px;flex-wrap:wrap}.topline{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}.topline h2{margin:0;font-size:21px}.muted{color:var(--muted)}button,input{font:inherit}button{background:var(--mint);color:#06201d;border:0;border-radius:10px;padding:10px 16px;font-weight:700;cursor:pointer}button:active{transform:scale(.98)}button.secondary{background:var(--panel2);border:1px solid var(--line);color:var(--text)}\n.grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px}.card{background:linear-gradient(145deg,#162741,#101c30);border:1px solid var(--line);border-radius:16px;padding:18px;min-width:0;box-shadow:0 8px 28px #0002}.metric-label{color:var(--muted);font-size:14px}.metric-value{font-size:clamp(27px,4vw,36px);font-weight:750;margin-top:9px;direction:ltr;text-align:right}.metric-foot{font-size:12px;color:var(--muted);margin-top:5px}.green{color:var(--green)}.red{color:var(--red)}.amber{color:var(--amber)}\n.section{margin-top:20px}.section-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}.section h2{font-size:18px;margin:0}.search{width:min(100%,260px);background:#0b1729;border:1px solid var(--line);color:var(--text);padding:10px 12px;border-radius:9px;outline:none}.search:focus{border-color:var(--mint)}\n.table-wrap{overflow:auto}table{width:100%;border-collapse:collapse;min-width:560px}th,td{text-align:right;padding:13px 10px;border-bottom:1px solid #263750}th{font-size:12px;color:var(--muted);font-weight:600}td{font-size:14px}.pill{display:inline-block;padding:4px 9px;border-radius:30px;font-size:12px;background:#193a35;color:var(--green)}.pill.stale{background:#49351c;color:var(--amber)}.empty{text-align:center;padding:26px;color:var(--muted)}\n.events{display:grid;gap:9px}.event{display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--line);border-radius:11px;background:#0e1a2c}.event-mark{width:9px;height:9px;flex:none;border-radius:50%;background:var(--mint)}.event-main{min-width:0;flex:1}.event-title{overflow-wrap:anywhere}.event-meta{font-size:12px;color:var(--muted);margin-top:3px}.footer{margin-top:22px;text-align:center;color:var(--muted);font-size:12px}\n@media(max-width:900px){.grid{grid-template-columns:repeat(2,minmax(0,1fr))}header{align-items:flex-start}.live{white-space:nowrap}main{padding-top:19px}.card{padding:15px}}\n@media(max-width:390px){.grid{gap:9px}.metric-value{font-size:25px}.card{padding:12px}.brand p{font-size:12px}}\n\n.db-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(270px,1fr));gap:14px}.db-card{border:1px solid var(--line);background:#0e1a2c;border-radius:13px;padding:15px;min-width:0}.db-head{display:flex;align-items:center;justify-content:space-between;gap:10px}.db-head h3{font-size:16px;margin:0}.db-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin-top:14px}.db-metric{padding:10px;border:1px solid var(--line);border-radius:9px;min-width:0}.db-metric span{display:block;color:var(--muted);font-size:12px}.db-metric strong{display:block;margin-top:5px;overflow-wrap:anywhere}.db-foot{color:var(--muted);font-size:12px;margin:12px 0}.db-foot p{margin:5px 0}.db-card button{margin-top:4px}\n";
const dashboardJs = "const byId = id => document.getElementById(id);\nlet currentProjects = [];\nlet currentDatabases = [];\nfunction el(tag, text, cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n}\nfunction ago(ts){if(!ts)return '—';const sec=Math.max(0,Math.floor((Date.now()-ts)/1000));if(sec<60)return 'قبل '+sec+' ثانية';if(sec<3600)return 'قبل '+Math.floor(sec/60)+' دقيقة';return 'قبل '+Math.floor(sec/3600)+' ساعة'}\nfunction renderProjects(){const q=byId('filter').value.trim().toLowerCase();const rows=byId('projectRows');rows.replaceChildren();const list=currentProjects.filter(p=>(p.projectId+' '+p.service).toLowerCase().includes(q));if(!list.length){rows.append(el('tr'));rows.firstChild.append(el('td','لا توجد خدمات مطابقة','empty'));rows.firstChild.firstChild.colSpan=8;return}for(const p of list){const tr=el('tr');[p.projectId,p.service,String(p.requests),String(p.errors),p.latencyCount ? p.latencyAvgMs.toFixed(1)+' / '+p.latencyP95Ms.toFixed(1)+' ms' : '—',p.availabilityCount ? p.availabilityPercent.toFixed(1)+'%' : '—',ago(p.lastSeen)].forEach(v=>tr.append(el('td',v)));const td=el('td');td.append(el('span',p.status==='healthy'?'متصل':'متوقف عن الإرسال',p.status==='healthy'?'pill':'pill stale'));tr.append(td);rows.append(tr)}}\nfunction bytes(n){if(n==null)return '—';const units=['B','KB','MB','GB','TB'];let v=Number(n),i=0;while(v>=1024&&i<units.length-1){v/=1024;i++}return v.toFixed(i?1:0)+' '+units[i]}\nfunction renderDatabases(items){const root=byId('databaseCards');root.replaceChildren();if(!items.length){root.append(el('div','لم تتم إضافة اتصال قاعدة بيانات بعد. أضف DATABASE_MONITORS على الخادم.','empty'));return}for(const db of items){const card=el('article',undefined,'db-card');const head=el('div',undefined,'db-head');head.append(el('h3',db.name+' · '+db.engine));head.append(el('span',db.status==='healthy'?'متصلة':db.status==='disconnected'?'منقطعة':'غير معروفة',db.status==='healthy'?'pill': 'pill stale'));card.append(head);const grid=el('div',undefined,'db-grid');const values=[['زمن الاتصال',db.connectionMs==null?'—':db.connectionMs+' ms'],['حجم القاعدة',bytes(db.databaseSizeBytes)],['الاتصالات النشطة',(db.activeConnections??'—')+' / '+(db.maxConnections??'—')],['استهلاك الاتصالات',db.connectionUtilizationPercent==null?'—':db.connectionUtilizationPercent+'%'],['الأقفال المنتظرة',db.waitingLocks??'—'],['أطول استعلام نشط',db.longestActiveQueryMs==null?'—':db.longestActiveQueryMs+' ms'],['Deadlocks',db.deadlocks??'—'],['الاتصالات المنتظرة',db.waitingConnections??'—']];for(const [label,value] of values){const metric=el('div',undefined,'db-metric');metric.append(el('span',label));metric.append(el('strong',String(value)));grid.append(metric)}card.append(grid);const foot=el('div',undefined,'db-foot','آخر فحص: '+(db.checkedAt?new Date(db.checkedAt).toLocaleString('ar'):'—')+' · سجل العينات '+(db.historyCount??'متاح عبر تفاصيل API'));if(db.error)foot.append(el('p',db.error,'red'));card.append(foot);const detail=el('button','عرض السجل','secondary');detail.type='button';detail.addEventListener('click',()=>loadDatabaseHistory(db.id));card.append(detail);root.append(card)}}\nasync function loadDatabaseHistory(id){try{const r=await fetch('/api/databases/'+encodeURIComponent(id),{cache:'no-store'});if(!r.ok)throw Error('HTTP '+r.status);const data=await r.json();const root=byId('databaseHistory');root.replaceChildren();root.append(el('h3','سجل '+data.name));const rows=(data.history||[]).slice(-30).reverse();if(!rows.length)root.append(el('p','لا توجد عينات تاريخية بعد.','empty'));for(const item of rows){const row=el('div',undefined,'event');row.append(el('div',item.type+' · '+new Date(item.at).toLocaleString('ar')+(item.metrics?' · '+bytes(item.metrics.databaseSizeBytes):item.error?' · '+item.error:''),'event-title'));root.append(row)}}catch(e){byId('databaseHistory').textContent='تعذر تحميل سجل قاعدة البيانات.'}}\nfunction renderEvents(items){const root=byId('eventList');root.replaceChildren();if(!items.length){root.append(el('div','لا توجد أحداث بعد','empty'));return}for(const e of items.slice(0,12)){const item=el('div',undefined,'event');item.append(el('i',undefined,'event-mark'));const main=el('div',undefined,'event-main');main.append(el('div',e.projectId+' · '+e.service+' · '+e.name,'event-title'));main.append(el('div',new Date(e.timestamp).toLocaleString('ar')+' — '+e.type+' — '+e.value,'event-meta'));item.append(main);root.append(item)}}\nasync function load(){const btn=byId('refresh');btn.disabled=true;try{const [sr,er,dr]=await Promise.all([fetch('/api/summary',{cache:'no-store'}),fetch('/api/events',{cache:'no-store'}),fetch('/api/databases',{cache:'no-store'})]);if(sr.status===401||er.status===401||dr.status===401){document.body.replaceChildren(el('main','انتهت جلسة المصادقة. أعد فتح الرابط وسجّل الدخول.'));return}if(!sr.ok||!er.ok||!dr.ok)throw Error('HTTP '+sr.status+' / '+er.status);const data=await sr.json(),ev=await er.json(),db=await dr.json();byId('services').textContent=data.totals.services;byId('requests').textContent=data.totals.requests;byId('errors').textContent=data.totals.errors;byId('eventCount').textContent=ev.events.length;byId('healthy').textContent=data.totals.healthy;byId('stale').textContent=data.totals.stale;currentProjects=data.projects;currentDatabases=db.databases||[];renderProjects();renderDatabases(currentDatabases);renderEvents(ev.events);byId('updated').textContent='آخر تحديث: '+new Date().toLocaleTimeString('ar');}catch(err){byId('updated').textContent='تعذر تحديث البيانات — تحقق من اتصال الخادم';}finally{btn.disabled=false}}\nbyId('refresh').addEventListener('click',load);byId('filter').addEventListener('input',renderProjects);byId('export').addEventListener('click',()=>{const rows=[['project','service','requests','errors','latencyAvgMs','latencyP95Ms','availabilityPercent','lastSeen','status'],...currentProjects.map(p=>[p.projectId,p.service,p.requests,p.errors,p.latencyAvgMs??'',p.latencyP95Ms??'',p.availabilityPercent??'',p.lastSeen?new Date(p.lastSeen).toISOString():'',p.status])];const csv='\\uFEFF'+rows.map(r=>r.map(v=>'\\\"'+String(v).replaceAll('\\\"','\\\"\\\"')+'\\\"').join(',')).join('\\r\\n');const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='rasid-monitoring.csv';a.click();URL.revokeObjectURL(url)});load();setInterval(load,10000);\n";

const html = String.raw`<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#0b1424"><title>راصد | مركز المراقبة</title>
<link rel="stylesheet" href="/dashboard.css"></head>
<body>
<header><div class="brand"><h1>RASID <span> | راصد</span></h1><p>مركز مراقبة أداء الأنظمة والخدمات</p></div><div class="live"><i class="dot"></i><span>الخادم متصل</span></div></header>
<main>
<div class="topline"><div><h2>نظرة عامة</h2><div class="muted" id="updated">جارٍ تحميل المؤشرات...</div></div><div class="actions"><button id="export" class="secondary" type="button">تصدير CSV</button><button id="refresh" class="secondary" type="button">تحديث الآن ↻</button></div></div>
<div class="grid">
<section class="card"><div class="metric-label">المشاريع والخدمات</div><div class="metric-value" id="services">—</div><div class="metric-foot">الخدمات التي أرسلت قياسات</div></section>
<section class="card"><div class="metric-label">إجمالي الطلبات</div><div class="metric-value" id="requests">—</div><div class="metric-foot">الطلبات المسجلة في القياسات</div></section>
<section class="card"><div class="metric-label">الأخطاء</div><div class="metric-value" id="errors">—</div><div class="metric-foot">الأخطاء المرسلة من الخدمات</div></section>
<section class="card"><div class="metric-label">الخدمات المتصلة</div><div class="metric-value green" id="healthy">—</div><div class="metric-foot">ترسل بيانات حديثة</div></section><section class="card"><div class="metric-label">الخدمات المتوقفة</div><div class="metric-value amber" id="stale">—</div><div class="metric-foot">لم ترسل بيانات حديثة</div></section><section class="card"><div class="metric-label">الأحداث المسجلة</div><div class="metric-value" id="eventCount">—</div><div class="metric-foot">آخر الأحداث المستلمة</div></section>
</div>
<section class="section card"><div class="section-head"><h2>قواعد البيانات</h2><span class="muted">فحوص PostgreSQL الدورية</span></div><div id="databaseCards" class="db-cards"><div class="empty">جارٍ تحميل قواعد البيانات...</div></div><div id="databaseHistory" class="events"></div></section>
<section class="section card"><div class="section-head"><h2>المشاريع والخدمات المراقبة</h2><input id="filter" class="search" type="search" placeholder="ابحث عن مشروع أو خدمة"></div><div class="table-wrap"><table><thead><tr><th>المشروع</th><th>الخدمة</th><th>الطلبات</th><th>الأخطاء</th><th>متوسط / P95 الاستجابة</th><th>التوافر</th><th>آخر اتصال</th><th>الحالة</th></tr></thead><tbody id="projectRows"><tr><td colspan="8" class="empty">جارٍ تحميل البيانات...</td></tr></tbody></table></div></section>
<section class="section card"><div class="section-head"><h2>آخر الأحداث</h2><span class="muted" id="eventHint">تحديث تلقائي كل 10 ثوانٍ</span></div><div class="events" id="eventList"><div class="empty">لا توجد أحداث بعد</div></div></section>
<div class="footer">RASID Observability · نسخة تجريبية 0.3.0 · لا ترسل بيانات حساسة</div>
</main>
<script src="/dashboard.js" defer></script></body></html>`;

function send(res, status, obj) {
  res.writeHead(status, {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
  res.end(JSON.stringify(obj));
}
function authorized(req) {
  if (!user || !pass) return process.env.NODE_ENV !== 'production';
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  let raw;
  try { raw = Buffer.from(h.slice(6), 'base64').toString(); } catch { return false; }
  const i = raw.indexOf(':');
  return i > 0 && raw.slice(0, i) === user && raw.slice(i + 1) === pass;
}
function ingestAuth(req, id) {
  const h = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const expected = tokens[id];
  if (typeof expected !== 'string' || !expected || h.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(h), Buffer.from(expected));
}

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && u.pathname === '/api/health') return send(res, 200, {status:'ok',service:'rasid-observability',version:'0.3.0'});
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
    for (const m of batch) {
      if (!m || typeof m.projectId !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,63}$/.test(m.projectId) || !ingestAuth(req, m.projectId)) return send(res, 401, {error:'UNAUTHORIZED_PROJECT'});
      if (typeof m.service !== 'string' || !m.service.trim() || m.service.length > 128 || typeof m.name !== 'string' || !m.name.trim() || m.name.length > 128 || typeof m.value !== 'number' || !Number.isFinite(m.value) || (m.timestamp !== undefined && (typeof m.timestamp !== 'number' || !Number.isFinite(m.timestamp) || m.timestamp < 0 || m.timestamp > Date.now() + 300000)) || !['counter','gauge','histogram','error','availability'].includes(m.type)) return send(res, 422, {error:'INVALID_METRIC'});
    }
    for (const m of batch) { const p = {...m,timestamp:Number(m.timestamp)||Date.now()}; points.push(p); events.unshift(p); }
    if (points.length > 5000) points.splice(0, points.length - 5000);
    if (events.length > 200) events.length = 200;
    return send(res, 202, {accepted:batch.length});
  }
  if (req.method === 'GET' && u.pathname.startsWith('/api/')) {
    if (!authorized(req)) { res.writeHead(401, {'www-authenticate':'Basic realm="RASID"','cache-control':'no-store'}); return res.end('Authentication required'); }
    if (u.pathname === '/api/events') return send(res, 200, {events});
    if (u.pathname === '/api/databases') return send(res, 200, { databases: databaseMonitor ? databaseMonitor.list() : [] });
    const databasePrefix = '/api/databases/';
    const databaseId = u.pathname.startsWith(databasePrefix) ? u.pathname.slice(databasePrefix.length) : '';
    if (databaseId) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(databaseId)) return send(res, 404, {error:'DATABASE_NOT_FOUND'});
      const database = databaseMonitor?.get(databaseId);
      return database ? send(res, 200, database) : send(res, 404, {error:'DATABASE_NOT_FOUND'});
    }
    if (u.pathname === '/api/summary') {
      const map = new Map();
      for (const p of points) {
        const k = p.projectId + ':' + p.service;
        const o = map.get(k) || {projectId:p.projectId,service:p.service,requests:0,errors:0,lastSeen:0,latencySamples:[],availabilitySamples:[]};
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
      return send(res, 200, {totals:{services:projects.length,requests:projects.reduce((a,p)=>a+p.requests,0),errors:projects.reduce((a,p)=>a+p.errors,0),healthy:projects.filter(p=>p.status==='healthy').length,stale:projects.filter(p=>p.status==='stale').length},projects});
    }
    return send(res, 404, {error:'NOT_FOUND'});
  }
  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
    if (!authorized(req)) { res.writeHead(401, {'www-authenticate':'Basic realm="RASID Dashboard"','cache-control':'no-store'}); return res.end('Authentication required'); }
    res.writeHead(200, {'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
    return res.end(html);
  }
  return send(res, 404, {error:'NOT_FOUND'});
});
server.listen(port, '0.0.0.0', () => console.log('RASID listening on ' + port));
async function shutdown() {
  server.close(async () => {
    if (databaseMonitor) await databaseMonitor.close();
    process.exit(0);
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
