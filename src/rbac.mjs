import crypto from 'node:crypto';
const ID=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
export const ROLE_PERMISSIONS=Object.freeze({
 owner:Object.freeze(['monitoring.read','monitoring.manage','projects.read','projects.manage','members.read','members.manage','databases.read','databases.manage','alerts.read','alerts.manage']),
 admin:Object.freeze(['monitoring.read','monitoring.manage','projects.read','projects.manage','members.read','databases.read','databases.manage','alerts.read','alerts.manage']),
 operator:Object.freeze(['monitoring.read','monitoring.manage','projects.read','databases.read','alerts.read']),
 viewer:Object.freeze(['monitoring.read','projects.read','databases.read','alerts.read'])
});
export function normalizeDashboardUsers(raw,legacy={}){
 let parsed;try{parsed=typeof raw==='string'?JSON.parse(raw||'{}'):(raw||{});}catch{throw new Error('DASHBOARD_USERS must be valid JSON.');}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('DASHBOARD_USERS must be an object keyed by username.');
 const users={};
 for(const [username,value] of Object.entries(parsed)){
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(username)||!value||typeof value!=='object'||Array.isArray(value)||typeof value.password!=='string'||value.password.length<16||!ID.test(value.organizationId||'')||!Object.hasOwn(ROLE_PERMISSIONS,value.role))throw new Error('Each dashboard user needs a valid username, password of at least 16 characters, organizationId, and supported role.');
  users[username]=Object.freeze({username,password:value.password,organizationId:value.organizationId,role:value.role,permissions:ROLE_PERMISSIONS[value.role]});
 }
 if(!Object.keys(users).length&&legacy.username&&legacy.password)users[legacy.username]=Object.freeze({username:legacy.username,password:legacy.password,organizationId:'*',role:'owner',permissions:ROLE_PERMISSIONS.owner});
 return Object.freeze(users);
}
export function authenticateDashboardUser(authorization,users){
 const match=/^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(String(authorization||''));if(!match)return null;
 let raw;try{raw=Buffer.from(match[1],'base64').toString('utf8');}catch{return null;}
 const split=raw.indexOf(':');if(split<1)return null;
 const username=raw.slice(0,split),password=raw.slice(split+1),user=users[username];
 const supplied=crypto.createHash('sha256').update(password).digest(),expected=crypto.createHash('sha256').update(user?.password||'invalid-user-password').digest();
 return user&&crypto.timingSafeEqual(supplied,expected)?user:null;
}
export function hasPermission(user,permission){return Boolean(user&&user.permissions.includes(permission));}
export function scopeToUserOrganization(user,items){if(!user)return[];return user.organizationId==='*'?items:items.filter(item=>item.organizationId===user.organizationId);}
