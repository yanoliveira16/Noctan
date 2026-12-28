import {randomBytes,timingSafeEqual} from "node:crypto";
// This secret is never stored, returned in /pairing, logged or placed in
// renderer source. Desktop imports gateway and server from the same process.
const secret=randomBytes(32).toString("base64url");
const HEADER="x-noctan-mobile-project";
const ID="[A-Za-z0-9-]{1,100}";
const routePattern=new RegExp("^/api/projects/("+ID+")(?:/(board|coordinator|proposals|dispatch))?$");
const movePattern=new RegExp("^/api/sessions/("+ID+")/project$");
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
export const isLoopback=address=>["127.0.0.1","::1","::ffff:127.0.0.1"].includes(String(address||""));
export const authenticateMobileBearer=(auth,token)=>typeof token==="string"&&token.length>=32&&same(auth,"Bearer "+token);
// Pairing is local provisioning, unlike the Bearer-authenticated Android API.
// A loopback proxy alone is not proof of local origin; reject forwarded
// requests and alternate hosts/origins. A transparent proxy that rewrites all
// of these cannot be distinguished from a local CLI; never expose /pairing
// through such a proxy or tunnel.
export function localPairingRequest(req,mobilePort=4178,desktopPort=4177) {
  const h=req.headers||{},raw=req.url;
  if(raw!=="/pairing"||!["GET","OPTIONS"].includes(req.method)||!isLoopback(req.socket?.remoteAddress))return false;
  if(!["127.0.0.1","localhost","[::1]"].some(name=>h.host===name+":"+mobilePort))return false;
  if(["forwarded","x-forwarded-for","x-forwarded-host","x-forwarded-proto","x-forwarded-port","x-real-ip","cf-connecting-ip"].some(k=>Object.hasOwn(h,k)))return false;
  const origins=["127.0.0.1","localhost","[::1]"].map(name=>"http://"+name+":"+desktopPort);
  if(Object.hasOwn(h,"origin")){
    if(!origins.includes(h.origin))return false;
  }else{
    // No-Origin local internal callers (curl, scripts) continue working.
    // Browser cross-site navigation without Origin must not get the secret.
    if(h.referer||h["sec-fetch-site"]==="cross-site"||req.method==="OPTIONS")return false;
  }
  if(req.method==="OPTIONS"&&(h["access-control-request-method"]!=="GET"||h["access-control-request-headers"]))return false;
  return true;
}
export function mobileProjectRoute(method,raw) {
  if(typeof raw!=="string"||raw.length>260||!raw.startsWith("/")||/[?%#\\]/.test(raw)||raw.split("/").some(x=>x==="."||x===".."))return null;
  if(raw==="/api/projects")return method==="GET"?{action:"list"}:method==="POST"?{action:"create"}:null;
  let m=routePattern.exec(raw);
  if(m&&m[0]===raw){
    if(["import","preview","confirm"].includes(m[1]))return null;
    const action=m[2]||(method==="GET"?"detail":method==="PATCH"?"edit":"");
    if(method==="GET"&&["detail","board"].includes(action)||method==="PATCH"&&action==="edit"||method==="POST"&&["coordinator","proposals","dispatch"].includes(action))return {action,id:m[1]};
  }
  m=movePattern.exec(raw);
  if(m&&m[0]===raw&&method==="POST")return {action:"move",id:m[1]};
  return null;
}
export function projectProxyHeaders(headers,authorizedProject=false) {
  // Incoming spoofed headers must be stripped on every route (including legacy).
  const filtered={};
  for(const [k,v] of Object.entries(headers||{}))
    if(![HEADER,"authorization","origin","referer","host"].includes(k.toLowerCase()))filtered[k]=v;
  filtered.host="127.0.0.1:4177";
  if(authorizedProject)filtered[HEADER]=secret;
  return filtered;
}
export function isAuthorizedMobileProjectRequest(req,port=4177) {
  return isLoopback(req.socket?.remoteAddress)&&req.headers?.host==="127.0.0.1:"+port&&
    !req.headers?.origin&&Boolean(mobileProjectRoute(req.method,req.url))&&same(req.headers?.[HEADER],secret);
}
// Existing verified desktop clients may omit this expectation. Mobile sends
// both fields on every existing thread request, also when not in a project.
export function matchesExpectedProjectMembership(session,body) {
  if(!Object.hasOwn(body,"expectedProjectAssignedAt"))return true;
  return Boolean(session&&typeof body.sessionId==="string"&&Object.hasOwn(body,"projectId")&&
    body.projectId===(session.projectId||null)&&body.expectedProjectAssignedAt===(session.projectAssignedAt||null));
}
const own=(o,k)=>Object.hasOwn(o,k);
const fields=(o,keys,required=[])=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k))&&required.every(k=>own(o,k));
export function validateMobileProjectBody(action,body) {
  // Server project validation remains authoritative. Mobile does not connect
  // workspaces or import data from another device/account.
  const common=["name","description","instructions","context","repo","shareThreadContext"];
  if(action==="create"||action==="edit"){
    if(!fields(body,action==="edit"?[...common,"archived"]:common,action==="create"?["name"]:[])||!Object.keys(body).length)return false;
    return Object.entries(body).every(([k,v])=>["shareThreadContext","archived"].includes(k)?typeof v==="boolean":typeof v==="string");
  }
  if(action==="move")return fields(body,["projectId"],["projectId"])&&(body.projectId===null||typeof body.projectId==="string"&&new RegExp("^"+ID+"$").test(body.projectId));
  if(action==="coordinator")return fields(body,[]);
  if(action==="proposals")return fields(body,["tasks"],["tasks"])&&Array.isArray(body.tasks)&&body.tasks.length>=1&&body.tasks.length<=6&&body.tasks.every(t=>fields(t,["title","prompt"],["title","prompt"])&&typeof t.title==="string"&&typeof t.prompt==="string");
  if(action==="dispatch")return fields(body,["ids","model","resumeOnRestart"],["ids","model","resumeOnRestart"])&&Array.isArray(body.ids)&&body.ids.length>=1&&body.ids.length<=6&&body.ids.every(id=>typeof id==="string"&&new RegExp("^"+ID+"$").test(id))&&fields(body.model,["provider","model","effort"],["provider","model","effort"])&&Object.values(body.model).every(v=>typeof v==="string")&&typeof body.resumeOnRestart==="boolean";
  return false;
}
export async function readMobileProjectBody(req,action) {
  const parts=[];let size=0;
  // 6x40k prompts plus JSON overhead; bounded, strict UTF-8 and JSON.
  for await(const c of req){const b=Buffer.isBuffer(c)?c:Buffer.from(c);size+=b.length;if(size>512*1024)throw Error("Requisição de projeto muito grande.");parts.push(b);}
  if(!/^application\/json(?:\s*;|\s*$)/i.test(req.headers?.["content-type"]||""))throw Error("Informe JSON.");
  const value=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)));
  if(!validateMobileProjectBody(action,value))throw Error("Campos não permitidos no projeto móvel. Configure a pasta no computador.");
  return Buffer.from(JSON.stringify(value));
}

