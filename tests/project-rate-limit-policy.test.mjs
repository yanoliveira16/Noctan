import test from "node:test";
import assert from "node:assert/strict";
import { claudeLimitEvidence,openaiLimitEvidence,createRatePause,claimRateRetry } from "../project-rate-limit-policy.mjs";
const now=Date.parse("2026-12-28T03:00:00Z"),later=now+120000;
const event=(rate_limit_info,session_id="sdk-session")=>({type:"rate_limit_event",session_id,rate_limit_info});
const claude=(fields)=>claudeLimitEvidence(event(fields),{sessionId:"sdk-session",now});
const claudeInfo={status:"rejected",resetsAt:later/1000,overageEnabled:false};
const error=(code,headers,status=429)=>({status,code,headers});
const openai=(code,headers)=>openaiLimitEvidence(error(code,headers),{now});
const scope={projectId:"proj",projectRevision:"rev",workspace:"workspace-fixture",taskId:"task",parentId:"coordinator",authorizationId:"author-id",credentialBinding:"key-revision-id",provider:"anthropic",model:"model-fixture",effort:"low"};
const clean={requestRejectedBeforeAcceptance:true,assistantOutputCount:0,toolCallCount:0,externalEffectCount:0,acceptedResponseCount:0,unknownOutcome:false};
const make=(opts={})=>createRatePause({scope,evidence:claude(claudeInfo),explicitOptIn:true,proof:clean,now,...opts});
const clone=v=>JSON.parse(JSON.stringify(v));
test("Claude actual SDK event only: correct bound session, reset UTC, no fallback based on text",()=>{
 assert.equal(claudeLimitEvidence({type:"assistant",text:"resetsAt="+later},{sessionId:"sdk-session",now}),null);
 assert.equal(claudeLimitEvidence(event(claudeInfo,"other"),{sessionId:"sdk-session",now}),null);
 assert.equal(claude({...claudeInfo,resetsAt:later}).resetAt,null); // ms mistaken for sec
 const e=claude(claudeInfo);assert.equal(e.resetAt,new Date(later).toISOString());assert.equal(e.retryAt,e.resetAt);
 assert.equal(claude({...claudeInfo,status:"allowed_warning"}).retryAt,null);
 assert.equal(claude({...claudeInfo,resetsAt:(now-1000)/1000}).retryAt,null);
});
test("Claude credits required, overage enabled/unknown, future unknown code never auto-retry",()=>{
 for(const info of [{...claudeInfo,errorCode:"credits_required"},{...claudeInfo,overageEnabled:true},
  {...claudeInfo,overageEnabled:undefined},{...claudeInfo,errorCode:"unknown"}]){
   const e=claude(info);assert.equal(e.retryAt,null);assert.equal(make({evidence:e}).state,"manual-review");
 }
 assert.equal(claude({...claudeInfo,errorCode:"credits_required"}).status,"credits-required");
});
test("OpenAI only real temporary 429 with explicit provider retry-after; informational reset not scheduling",()=>{
 const e=openai("rate_limit_exceeded",new Headers({"Retry-After":"120","X-Ratelimit-Reset-Requests":"1s","X-Ratelimit-Reset-Tokens":"6m0s","X-Ratelimit-Reset-Project-Tokens":"1m1s"}));
 assert.equal(e.retryAt,new Date(later).toISOString());assert.equal(e.resetAt,null);
 assert.deepEqual(e.resets,{requests:new Date(now+1000).toISOString(),tokens:new Date(now+360000).toISOString(),"project-tokens":new Date(now+61000).toISOString()});
 assert.equal(openai("rate_limit_exceeded",{"x-ratelimit-reset-requests":"1s"}).retryAt,null);
 assert.equal(openai("rate_limit_exceeded",{"Retry-After":"120","retry-after-ms":"180000"}).retryAt,new Date(now+180000).toISOString());
 assert.equal(openai("rate_limit_exceeded",{"Retry-After":new Date(later).toUTCString()}).retryAt,new Date(later).toISOString());
 assert.equal(openai("rate_limit_exceeded",{"Retry-After":"soon"}).retryAt,null);
 assert.equal(openai("rate_limit_exceeded",{"Retry-After":"120","x-should-retry":"false"}).retryAt,null);
 assert.equal(openai("rate_limit_exceeded",{"Retry-After":"120","x-should-retry":" false "}).retryAt,null);
 assert.equal(openai("rate_limit_exceeded",{"Retry-After":"120","retry-after-ms":"999999999"}).retryAt,null);
 assert.equal(openaiLimitEvidence(error("rate_limit_exceeded",{"Retry-After":"120"},503),{now}),null);
});
test("OpenAI quota/spend/billing and unknown 429 are manual even with headers",()=>{
 for(const code of ["insufficient_quota","billing_not_active","credit_balance_exhausted","api_key_spend_limit_exceeded","project_spend_limit_exceeded","organization_spend_limit_exceeded","organization_usage_limit_exceeded",undefined,"unknown","slow_down"]){
  const e=openai(code,{"retry-after-ms":"1000","x-ratelimit-reset-requests":"1s"});assert.equal(e.retryAt,null);
  assert.equal(make({scope:{...scope,provider:"openai"},evidence:e}).state,"manual-review");
 }
});
test("pause requires explicit authorization, same provider, fresh evidence and proven untouched task",()=>{
 const record=make();assert.equal(record.state,"waiting-reset");assert.equal(record.retryAt,new Date(later).toISOString());
 assert.equal(make({explicitOptIn:false}).state,"manual-review");
 for(const proof of [null,{...clean,requestRejectedBeforeAcceptance:false},{...clean,assistantOutputCount:1},{...clean,toolCallCount:1},{...clean,externalEffectCount:1},{...clean,acceptedResponseCount:1},{...clean,unknownOutcome:true}]){
  assert.equal(make({proof}).state,"manual-review");
 }
 assert.equal(make({scope:{...scope,provider:"openai"}}),null);
 assert.equal(make({now:now+61000}).state,"manual-review");
 assert.equal(make({scope:{...scope,credentialBinding:""}}),null);
});
function mockDurableDisk(record){
 let disk=JSON.stringify({[record.id]:record});
 return {reload:()=>({claimOnce:async(id,expected,claimed)=>{
   const data=JSON.parse(disk);
   if(data[id]?.state!=="waiting-reset"||JSON.stringify(data[id])!==JSON.stringify(expected))return false;
   data[id]=claimed;disk=JSON.stringify(data);return true;
 }}),read:()=>JSON.parse(disk)[record.id]};
}
test("atomic claim once across simultaneous ticks and reboot; no launch in helper",async()=>{
 const record=make(),disk=mockDurableDisk(record),attempt=(extra={})=>claimRateRetry({record:clone(record),currentScope:scope,
   stillOptedIn:true,taskState:"paused-rate-limit",now:later,store:disk.reload(),...extra});
 assert.equal(await attempt({now:later-1}),null);assert.equal(await attempt({stillOptedIn:false}),null);
 assert.equal(await attempt({taskState:"completed"}),null);
 assert.equal(await attempt({now:later+3600001}),null);
 for(const k of Object.keys(scope))assert.equal(await attempt({currentScope:{...scope,[k]:"changed"}}),null,k);
 const claims=await Promise.all([attempt(),attempt(),attempt()]);assert.equal(claims.filter(Boolean).length,1);assert.equal(disk.read().state,"claimed");
 // Process died after durable claim; old waiting snapshot must never re-run.
 assert.equal(await attempt(),null);
 assert.equal(await attempt({record:disk.read()}),null);
 const secondWindow=make({evidence:claude({...claudeInfo,resetsAt:(later+60000)/1000})});
 assert.equal(secondWindow.id,record.id);assert.equal(await attempt({record:secondWindow,now:later+60000}),null);
});
test("OpenAI single claim possible from explicit retry after and untouched run, not from reset bucket",async()=>{
 const openScope={...scope,provider:"openai"};
 const e=openai("rate_limit_exceeded",{"retry-after-ms":"120000"});
 const rec=make({scope:openScope,evidence:e});assert.equal(rec.state,"waiting-reset");
 const disk=mockDurableDisk(rec);
 assert.ok(await claimRateRetry({record:rec,currentScope:openScope,stillOptedIn:true,taskState:"paused-rate-limit",now:later,store:disk.reload()}));
 assert.equal(await claimRateRetry({record:rec,currentScope:openScope,stillOptedIn:true,taskState:"paused-rate-limit",now:later,store:disk.reload()}),null);
});