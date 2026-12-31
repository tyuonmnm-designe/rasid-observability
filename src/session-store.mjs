import crypto from 'node:crypto';
function parseCookies(header=''){const cookies={};for(const part of String(header).split(';')){const i=part.indexOf('=');if(i<1)continue;try{cookies[part.slice(0,i).trim()]=decodeURIComponent(part.slice(i+1).trim());}catch{}}return cookies;}
export function createSessionStore({ttlMs=8*60*60*1000,now=()=>Date.now(),secure=true}={}){
 const sessions=new Map(),cookieName='rasid_session',options=`Path=/; HttpOnly; SameSite=Strict${secure?'; Secure':''}`;
 function prune(){const time=now();for(const [id,s] of sessions)if(s.expiresAt<=time)sessions.delete(id);}
 return Object.freeze({
  create(user){prune();const id=crypto.randomBytes(32).toString('base64url'),expiresAt=now()+ttlMs;sessions.set(id,{user,expiresAt});return{id,expiresAt,cookie:`${cookieName}=${id}; ${options}; Max-Age=${Math.floor(ttlMs/1000)}`};},
  read(header){prune();const id=parseCookies(header)[cookieName];if(!id||!/^[A-Za-z0-9_-]{40,}$/.test(id))return null;const s=sessions.get(id);return s&&s.expiresAt>now()?s.user:null;},
  revoke(header){const id=parseCookies(header)[cookieName];return Boolean(id&&sessions.delete(id));},
  revokeUser(username){let count=0;for(const [id,s] of sessions){if(s.user?.username===username){sessions.delete(id);count++;}}return count;},
  clearCookie(){return `${cookieName}=; ${options}; Max-Age=0`;},
  size(){prune();return sessions.size;}
 });
}
