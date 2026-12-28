import { createHash } from "node:crypto";

// Proposal only: not imported by server, UI, provider, or the boot recovery.
// Inputs must originate from the server's *actual provider callback*, not from
// model prose, user text, Relay or a public HTTP endpoint.
const MAX_EVIDENCE_MS = 8*24*60*60*1000;
const validNow = n => Number.isSafeInteger(n) && n>0;
const timestamp = (ms,now) => Number.isSafeInteger(ms) && ms>=now && ms<=now+MAX_EVIDENCE_MS ? new Date(ms).toISOString():null;
const nextAt=(delay,now)=>Number.isSafeInteger(delay)&&delay>=0?timestamp(now+delay,now):null;
const header=(headers,key)=>{
  if(typeof headers?.get==="function")return headers.get(key);
  if(!headers||typeof headers!=="object")return null;
  const match=Object.entries(headers).find(([name])=>name.toLowerCase()===key);
  return typeof match?.[1]==="string"?match[1]:null;
};
const durationMs=raw=>{
  if(typeof raw!=="string"||!/^\d+(?:\.\d+)?(?:ms|s|m|h|d)(?:\d+(?:\.\d+)?(?:ms|s|m|h|d))*$/.test(raw))return null;
  const units={ms:1,s:1000,m:60000,h:3600000,d:86400000};
  const sum=[...raw.matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h|d)/g)].reduce((n,m)=>n+Number(m[1])*units[m[2]],0);
  return Number.isSafeInteger(sum)?sum:null;
};
const strictNumber=raw=>typeof raw==="string"&&/^\d+(?:\.\d+)?$/.test(raw)?Number(raw):null;
const retryAfter=(headers,now)=>{
  const ms=strictNumber(header(headers,"retry-after-ms"));
  if(ms!==null)return nextAt(ms,now); // Valid but out-of-policy delays are manual, never shortened.
  const raw=header(headers,"retry-after"),seconds=strictNumber(raw);
  if(seconds!==null)return nextAt(seconds*1000,now);
  // RFC 9110 IMF-fixdate, not arbitrary JS-parsable dates or text.
  if(!raw||!/^\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(raw))return null;
  const parsed=Date.parse(raw);
  return timestamp(parsed,now);
};
export function claudeLimitEvidence(event,{sessionId,now=Date.now()}={}) {
  if(!validNow(now)||typeof sessionId!=="string"||!sessionId||event?.type!=="rate_limit_event"||event.session_id!==sessionId)return null;
  const info=event.rate_limit_info;
  if(!["allowed","allowed_warning","rejected"].includes(info?.status))return null;
  const resetAt=Number.isSafeInteger(info.resetsAt)?timestamp(info.resetsAt*1000,now):null;
  const credits=info.errorCode==="credits_required";
  const rejected=info.status==="rejected";
  const extra=info.overageEnabled;
  // No automatic paid overage. Unknown is not false. An explicit credits
  // rejection is never timer-retried, even if a reset happens to be present.
  const retryAt=rejected&&!credits&&info.errorCode===undefined&&extra===false?resetAt:null;
  return {provider:"anthropic",source:"sdk-rate-limit-event",status:credits?"credits-required":info.status,
    observedAt:new Date(now).toISOString(),resetAt,resetSource:resetAt?"rate_limit_info.resetsAt":null,
    retryAt,retrySource:retryAt?"rate_limit_info.resetsAt":null,
    overage:extra===true?"enabled":extra===false?"disabled":"unknown"};
}
export function openaiLimitEvidence(error,{now=Date.now()}={}) {
  if(!validNow(now)||error?.status!==429)return null;
  const code=error.code??error.error?.code;
  const knownBilling=new Set(["insufficient_quota","billing_not_active","credit_balance_exhausted","api_key_spend_limit_exceeded",
    "project_spend_limit_exceeded","organization_spend_limit_exceeded","organization_usage_limit_exceeded"]);
  const status=knownBilling.has(code)?"billing-blocked":code==="rate_limit_exceeded"?"rejected":"unknown-429";
  const headers=error.headers;
  // Each rate-limit bucket is informative; no invented aggregate reset, and
  // never schedule a retry from x-ratelimit-reset-* (OpenAI guidance).
  const resets={};
  for(const bucket of ["requests","tokens","project-tokens"]){
    const d=durationMs(header(headers,"x-ratelimit-reset-"+bucket));
    const at=d===null?null:nextAt(d,now);
    if(at)resets[bucket]=at;
  }
  const retryAt=status==="rejected"&&header(headers,"x-should-retry")?.trim().toLowerCase()!=="false"?retryAfter(headers,now):null;
  return {provider:"openai",source:"api-429",status,observedAt:new Date(now).toISOString(),
    resetAt:null,resetSource:null,resets,retryAt,retrySource:retryAt?"provider-retry-after":null,overage:"not-reported"};
}

const nonempty=v=>typeof v==="string"&&v.length>0&&v.length<=4096;
const fields=["projectId","projectRevision","workspace","taskId","parentId","authorizationId","credentialBinding","provider","model","effort"];
const sameScope=(a,b)=>fields.every(k=>nonempty(a?.[k])&&a[k]===b?.[k]);
const provedUnaccepted=proof=>proof?.requestRejectedBeforeAcceptance===true&&proof?.assistantOutputCount===0&&proof?.toolCallCount===0&&proof?.externalEffectCount===0&&proof?.acceptedResponseCount===0&&proof?.unknownOutcome===false;
const allowedEvidence=e=>(e?.provider==="anthropic"&&e.source==="sdk-rate-limit-event"&&e.status==="rejected"&&e.overage==="disabled"&&e.retrySource==="rate_limit_info.resetsAt"&&e.retryAt===e.resetAt)||
  (e?.provider==="openai"&&e.source==="api-429"&&e.status==="rejected"&&e.retrySource==="provider-retry-after");

// One local authorization, one retry maximum across reset windows and app
// restarts. authorizationId and credentialBinding must be server-generated
// opaque IDs, never API keys, never received from model/user text.
export function createRatePause({scope,evidence,explicitOptIn,proof,now=Date.now()}={}) {
  if(!validNow(now)||!sameScope(scope,scope)||!["anthropic","openai"].includes(scope.provider)||scope.provider!==evidence?.provider)return null;
  const boundScope=Object.fromEntries(fields.map(k=>[k,scope[k]]));
  const key=createHash("sha256").update(JSON.stringify([scope.projectId,scope.taskId,scope.authorizationId])).digest("hex");
  const retry=Date.parse(evidence.retryAt||"");
  const observed=Date.parse(evidence.observedAt||"");
  const eligible=explicitOptIn===true&&provedUnaccepted(proof)&&allowedEvidence(evidence)&&Number.isFinite(observed)&&observed<=now&&observed>=now-60000&&Number.isFinite(retry)&&retry>=now&&retry<=now+MAX_EVIDENCE_MS;
  return {id:key,scope:boundScope,state:eligible?"waiting-reset":"manual-review",retryAt:eligible?evidence.retryAt:null,
    evidence:{provider:evidence.provider,status:evidence.status,source:evidence.source,resetAt:evidence.resetAt??null,
      resets:evidence.resets??{},observedAt:evidence.observedAt,overage:evidence.overage,retryAt:evidence.retryAt??null,retrySource:evidence.retrySource??null},
    explicitOptIn:explicitOptIn===true,createdAt:new Date(now).toISOString(),claimedAt:null};
}
// Must be called under the real durable sessions lock / atomic CAS. Caller
// implements store.claimOnce(id, expected, claimed) with a durable monotonic
// unique ID. Never reset claims on re-normalization, expiration or reboot.
// A crash after claiming and before launching is manual review, *not* retry.
export async function claimRateRetry({record,currentScope,stillOptedIn,taskState,now=Date.now(),store}={}) {
  if(!validNow(now)||record?.state!=="waiting-reset"||record.claimedAt!==null||record.explicitOptIn!==true||stillOptedIn!==true||
    taskState!=="paused-rate-limit"||!sameScope(record.scope,currentScope)||typeof store?.claimOnce!=="function")return null;
  const at=Date.parse(record.retryAt||"");
  // Stale windows are not resurrected weeks later. No timer extrapolation.
  if(!Number.isFinite(at)||now<at||now-at>60*60*1000)return null;
  const claimed={...record,state:"claimed",claimedAt:new Date(now).toISOString()};
  if(await store.claimOnce(record.id,record,claimed)!==true)return null;
  return {id:record.id,scope:{...record.scope},retryAt:record.retryAt,claimedAt:claimed.claimedAt};
}
