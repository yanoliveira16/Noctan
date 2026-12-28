import test from "node:test";
import assert from "node:assert/strict";
import { proveHostedDirectMessage,proveHostedAcknowledgement,createVerifiedHostedWireAdapter,
 validateRelayInboxConsent,createScopedHostedReceiver,createLocalRelayLedger } from "../agent-relay-wire.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const b={state:"verified",inboxAvailable:true,workspaceId:"workspace-fixture",agentId:"recipient-fixture",agentName:"noctan-fixture"};
const m={delivery_id:"delivery-1",message_id:"msg-1",sender:"sender-fixture",sender_id:"sender-id",kind:"synthetic-proven-direct-kind",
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
 for(const wrong of [{...m,thread_id:"thread"},{...m,reply_to:"other"},{...m,sender_id:"other"},{...m,text:"different"},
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
