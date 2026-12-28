import test from "node:test";
import assert from "node:assert/strict";
import { proveHostedDirectMessage,proveHostedAcknowledgement,createVerifiedHostedWireAdapter,
 validateRelayInboxConsent,createScopedHostedReceiver,createLocalRelayLedger,createHostedInboxManager } from "../agent-relay-wire.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const b={state:"verified",inboxAvailable:true,workspaceId:"workspace-fixture",agentId:"recipient-fixture",agentName:"noctan-fixture"};
const m={delivery_id:"delivery-1",message_id:"msg-1",sender:"sender-fixture",sender_id:"sender-id",kind:"dm",
 channel_id:"channel-fixture",conversation_id:"conversation-fixture",thread_id:null,text:"fixture-nonce"};
const expected={verifiedSender:true,directTopLevel:true,messageId:m.message_id,deliveryId:m.delivery_id,
 senderId:m.sender_id,senderName:m.sender,marker:m.text};
const page=(messages=[],acknowledged=[])=>({messages,acknowledged});
const direct=()=>proveHostedDirectMessage(page([m]),b,expected);
const proof=()=>proveHostedAcknowledgement(page([],["delivery-1"]),b,direct(),"delivery-1");
const policy={enabled:true,userOptIn:true,replyMode:"notes-only",workspaceId:b.workspaceId,agentId:b.agentId,
 agentName:b.agentName,revision:"opt-in-1",routes:[{senderId:m.sender_id,projectId:"p",sessionId:"project-coordinator-p"}]};
test("nonce verifies only exact top-level direct message and never returns text or ID",()=>{
 const result=direct();assert.equal(result.directKind,m.kind);assert(!JSON.stringify(result).includes(m.text));
 assert(!JSON.stringify(result).includes(m.delivery_id));
 for(const wrong of [{...m,kind:"message"},{...m,thread_id:"thread"},{...m,reply_to:"other"},{...m,sender_id:"other"},{...m,text:"different"},
  {...m,message_id:"other"},{...m,delivery_id:"other"}])assert.throws(()=>proveHostedDirectMessage(page([wrong]),b,expected),/relay-nonce-unverified/);
 assert.throws(()=>proveHostedDirectMessage(page([m,m]),b,expected),/relay-nonce-unverified/);
 assert.throws(()=>proveHostedDirectMessage(page([m]),b,{...expected,verifiedSender:false}),/relay-nonce-unverified/);
});
test("no adapter before exact acknowledgement proof or after identity change",()=>{
 assert.throws(()=>createVerifiedHostedWireAdapter(direct(),b),/relay-wire-unverified/);
 for(const a of [[],["wrong"],["delivery-1","wrong"],[{delivery_id:"delivery-1",status:"error"}]])
  assert.throws(()=>proveHostedAcknowledgement(page([],a),b,direct(),"delivery-1"),/relay-ack-unverified/);
 assert.throws(()=>createVerifiedHostedWireAdapter(proof(),{...b,agentId:"different"}),/relay-wire-unverified/);
});
test("only proven top-level direct kind normalized; ambiguous deliveries, threads, self skipped",()=>{
 const a=createVerifiedHostedWireAdapter(proof(),b);
 const d=a.normalizePage(page([m,{...m,delivery_id:"d2",kind:"channel-post"},
  {...m,delivery_id:"d3",thread_id:"root"},{...m,delivery_id:"d4",sender_id:b.agentId},{...m,delivery_id:"d5",reply_to:"thread"},
  {...m,delivery_id:"duplicate"},{...m,delivery_id:"duplicate"}]),b);
 assert.equal(d.deliveries.length,1);assert.equal(d.deliveries[0].kind,"dm");
 assert.equal(d.deliveries[0].recipientId,b.agentId);assert.equal(d.deliveries[0].text,m.text);
 assert.throws(()=>a.normalizePage(page([m],["delivery-1"]),b),/relay-page-unverified/);
});
test("ACK only exact single ID and proven format, never ignores error envelope",()=>{
 const a=createVerifiedHostedWireAdapter(proof(),b);
 for(const r of [page([],[]),page([],["wrong"]),page([],["delivery-1","wrong"]),page([],[{delivery_id:"delivery-1"}]),
  {...page([],["delivery-1"]),error:"server-error"},{...page([],["delivery-1"]),ok:false}])assert.equal(a.verifyAcknowledgement(r,b,["delivery-1"]),false);
 assert.equal(a.verifyAcknowledgement(page([],["delivery-1"]),b,["delivery-1"]),true);
 const o=createVerifiedHostedWireAdapter(proveHostedAcknowledgement(page([],[{delivery_id:"delivery-1"}]),b,direct(),"delivery-1"),b);
 assert.equal(o.verifyAcknowledgement(page([],[{delivery_id:"delivery-1"}]),b,["delivery-1"]),true);
});
test("explicit sender, exact existing coordinator, notes-only consent; no ambiguous routes",()=>{
 assert(validateRelayInboxConsent(policy,b));
 for(const p of [{...policy,userOptIn:false},{...policy,enabled:false},{...policy,replyMode:"auto"},
  {...policy,agentId:"stale"},{...policy,routes:[{...policy.routes[0],sessionId:"unrelated"}]},
  {...policy,routes:[policy.routes[0],{...policy.routes[0],projectId:"q",sessionId:"project-coordinator-q"}]}])
  assert.equal(validateRelayInboxConsent(p,b),null);
});
test("construction never polls, no consent no read; durable notice before ack and dedup retry",async()=>{
 let read=0,acked=0,saves=0,notes=0,stored=null,allow=false,failedAck=true;
 const connector={hostedInboxTransport(normalize,verify){return {identity:()=>b,read:async()=>{read++;return normalize(page([m]),b)},
  verifyOwnedSender:async()=>true,acknowledge:async(_,ids)=>{acked++;assert.equal(notes,1);assert.equal(JSON.parse(stored).records[0].state,"noted");
  return {accepted:verify(page([],failedAck?[]:ids),b,ids)}}}}};
 const worker=createScopedHostedReceiver({connector,proof:proof(),binding:b,getConsent:async()=>allow?policy:null,
  store:{load:async()=>stored,save:async s=>{saves++;stored=s}},
  resolveCoordinator:async()=>({id:"project-coordinator-p",projectId:"p",projectRole:"coordinator",workspaceConnected:true}),
  appendNotice:async()=>{notes++;return {durable:true}}});
 assert.equal(read,0);assert.equal((await worker.tick()).state,"disabled");assert.equal(read,0);
 allow=true;assert.equal((await worker.tick()).state,"paused-error");assert.equal(acked,1);assert.equal(saves,2);
 failedAck=false;assert.equal((await worker.tick()).state,"polling");assert.equal(acked,2);assert.equal(notes,1);
 allow=false;assert.equal((await worker.tick()).state,"disabled");assert.equal(read,2);
});
test("local ledger atomic save, read, staged metadata only",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"noctan-relay-fixture-"));
 try{const file=join(dir,"state","ledger.json");const s=createLocalRelayLedger(file);
  assert.equal(await s.load(),null);await s.save('{"records":[]}');assert.equal(await s.load(),'{"records":[]}');
  await s.save('{"records":[{"key":"fixture","state":"noted"}]}');
  assert.equal(await readFile(file,"utf8"),'{"records":[{"key":"fixture","state":"noted"}]}');
 }finally{await rm(dir,{recursive:true,force:true})}
});

function managerFixture({allowAck=true,initial=null}={}){
 let state=initial, ledger=null,reads=0,acks=0,notices=0,owned=true,held=false;
 const events=[], timers=[];
 const connector={status:()=>({status:"connected",identityState:"verified",...b}),
  hostedInboxTransport(normalize,verify){return {identity:()=>b,verifyOwnedSender:async()=>owned,
   read:async()=>{reads++;return normalize(page(reads===1&&!initial?[m]:[]),b);},
   acknowledge:async(_,ids)=>{acks++;events.push("ack");assert.equal(notices,1);
     return {accepted:verify(page([],allowAck?ids:[]),b,ids)};}}}};
 const manager=createHostedInboxManager({connector,
  settingsStore:{load:async()=>state,save:async x=>{state=x;events.push("settings");}},
  ledgerStore:{load:async()=>ledger,save:async x=>{ledger=x;}},
  resolveCoordinator:async()=>held?null:{id:"project-coordinator-p",projectId:"p",projectRole:"coordinator",workspaceConnected:true},
  appendNotice:async(n,current)=>{assert(await current());notices++;events.push("note");return {durable:true}},
  setTimer:(fn,ms)=>{timers.push(ms);return 1},clearTimer:()=>{}});
 const input={senderId:m.sender_id,senderName:m.sender,projectId:"p",userOptIn:true,authorizeNonceAck:true,
  messageId:m.message_id,deliveryId:m.delivery_id,marker:m.text};
 return {manager,input,events,timers,stat:()=>({state,reads,acks,notices}),setOwned:x=>owned=x,setHeld:x=>held=x};
}
test("host default OFF; exact authorized calibration persists proof only after note and ACK; restart and disable",async()=>{
 const f=managerFixture();await f.manager.restore();assert.equal(f.stat().reads,0);assert.equal(f.manager.status().pollingActive,false);
 await f.manager.configure(f.input);assert.deepEqual(f.events.slice(0,3),["note","ack","settings"]);
 const saved=f.stat().state;assert(!saved.includes(m.text));assert(!saved.includes(m.delivery_id));
 await f.manager.disable();assert.equal(f.stat().state,"null");assert.equal(f.manager.status().pollingActive,false);
 const g=managerFixture({initial:saved});await g.manager.restore();assert.equal(g.stat().acks,0);assert.equal(g.stat().notices,0);assert.equal(g.stat().reads,0);assert.equal(g.manager.status().state,"awaiting-reconfirm");assert.equal(g.manager.status().pollingActive,false);assert.equal(g.manager.status().proofReady,true);
 await g.manager.disable();assert.equal(g.stat().state,"null");
});
test("host denied consent, unowned sender, missing coordinator, failed real receipt keep polling OFF",async()=>{
 for(const which of ["consent","sender","coordinator","ack"]){
  const f=managerFixture({allowAck:which!=="ack"});if(which==="sender")f.setOwned(false);if(which==="coordinator")f.setHeld(true);
  await assert.rejects(()=>f.manager.configure({...f.input,userOptIn:which!=="consent"}));
  assert.equal(f.manager.status().pollingActive,false);assert.equal(f.stat().state,null);
  assert.equal(f.stat().acks,which==="ack"?1:0);assert.equal(f.stat().notices,which==="ack"?1:0);
 }
});
test("host revoke while nonce in flight never ACKs or enables consent",async()=>{
 let resume;const barrier=new Promise(r=>resume=r);let acks=0,notes=0,stored=null;
 const connector={status:()=>({status:"connected",identityState:"verified",...b}),
  hostedInboxTransport(normalize){return {identity:()=>b,verifyOwnedSender:async()=>true,
    read:async()=>{await barrier;return normalize(page([m]),b)},acknowledge:async()=>{acks++;return {accepted:true}}}}};
 const manager=createHostedInboxManager({connector,settingsStore:{load:async()=>stored,save:async x=>{stored=x}},
  ledgerStore:{load:async()=>null,save:async()=>{}},resolveCoordinator:async()=>({id:"project-coordinator-p",projectId:"p",projectRole:"coordinator",workspaceConnected:true}),
  appendNotice:async()=>{notes++;return {durable:true}}});
 const configuring=manager.configure({senderId:m.sender_id,senderName:m.sender,projectId:"p",userOptIn:true,
  authorizeNonceAck:true,messageId:m.message_id,deliveryId:m.delivery_id,marker:m.text});
 await new Promise(r=>setImmediate(r));const stopped=manager.disable();resume();
 await assert.rejects(()=>configuring);await stopped;assert.equal(acks,0);assert.equal(notes,0);assert.equal(stored,"null");
});

test("failed disable persistence cannot revive inbox on reboot; only explicitly reconfirmed route resumes",async()=>{
  const savedPolicy={...policy,routes:[{...policy.routes[0],senderName:m.sender},{senderId:"second",senderName:"second",projectId:"q",sessionId:"project-coordinator-q"}]};
  let state=JSON.stringify({version:1,policy:savedPolicy,proof:proof()}), fail=false, reads=0, notes=0,acks=0;
  const timers=[];
  const mk=()=>createHostedInboxManager({
    connector:{status:()=>({status:"connected",identityState:"verified",...b}),
      hostedInboxTransport(normalize,verify){return {identity:()=>b,verifyOwnedSender:async()=>true,
        read:async()=>{reads++;return normalize(page([]),b)},
        acknowledge:async()=>{acks++;return {accepted:true}}};}},
    settingsStore:{load:async()=>state,save:async x=>{if(fail)throw Error("disk full");state=x}},
    ledgerStore:{load:async()=>null,save:async()=>{}},
    resolveCoordinator:async(p,s)=>({id:s,projectId:p,projectRole:"coordinator",workspaceConnected:true}),
    appendNotice:async()=>{notes++;return {durable:true}},
    setTimer:(fn,ms)=>{timers.push(fn);return timers.length},clearTimer:()=>{},
  });
  const old=mk();await old.restore();assert.equal(reads,0);
  // Reconfirm p, then q so both are consented in the current process.
  await old.configure({senderId:m.sender_id,senderName:m.sender,projectId:"p",userOptIn:true});
  await new Promise(r=>setImmediate(r));
  await old.configure({senderId:"second",senderName:"second",projectId:"q",userOptIn:true});
  await new Promise(r=>setImmediate(r));
  assert.equal(old.status().routes.length,2);assert.equal(old.status().pollingActive,true);
  fail=true;await assert.rejects(()=>old.disable(),{code:"relay-revocation-save-failed"});
  assert.equal(old.status().state,"revocation-save-failed");assert.equal(old.status().pollingActive,false);
  assert.equal(JSON.parse(state).policy.routes.length,2);
  const before=reads,next=mk();await next.restore();await new Promise(r=>setImmediate(r));
  assert.equal(next.status().state,"awaiting-reconfirm");assert.equal(next.status().proofReady,true);
  assert.equal(next.status().pollingActive,false);assert.equal(reads,before);assert.equal(notes,0);assert.equal(acks,0);
  fail=false;
  await next.configure({senderId:m.sender_id,senderName:m.sender,projectId:"p",userOptIn:true});
  await new Promise(r=>setImmediate(r));
  assert.equal(next.status().pollingActive,true);
  assert.deepEqual(next.status().routes.map(r=>r.projectId),["p"]);assert.equal(reads,before+1);
  assert.deepEqual(JSON.parse(state).policy.routes.map(r=>r.projectId),["p"]);
  await next.disable();assert.equal(state,"null");
});
