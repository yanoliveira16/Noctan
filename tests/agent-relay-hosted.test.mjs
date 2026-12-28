import test from "node:test";
import assert from "node:assert/strict";
import { discoverHostedRelay, relayArgs, createHostedInboxTransport, createRelayCoordinatorInbox, relayDiagnosticShape, inspectHostedInbox } from "../agent-relay-hosted.mjs";

const p={type:"string"}, schema=(properties={},required=[])=>({inputSchema:{type:"object",properties,required}});
const tools=new Map(Object.entries({describe_capabilities:schema(),join_relay:schema({name:p,description:p},["name"]),
 relay_status:schema(),list_relay_agents:schema({exact_agent:p,status:{...p,enum:["all","live","offline"]}}),
 check_relay_inbox:schema({acknowledge:{type:"array",items:p,maxItems:10}})}));
const name="noctan-test",workspaceId="w",agentId="own-1",address=name+"@cloud-id";
const identity={state:"verified",workspaceId,agentId,agentName:name,address,inboxAvailable:true,delivery:"polling-only"};
const desc={endpoint:{url:"https://agentrelay.com/cloud/api/v1/mcp/shared-sessions"},connection:{auth_mode:"oauth",scopes:["relay:mcp"],agent_name:name},
 workspace:{workspace_id:workspaceId},groups:[{id:"relay_messaging",status:"available",tools:[...tools.keys()]}]};
const roster={workspace_id:workspaceId,truncated:false,agents:[{name,address,agent_id:agentId,is_mine:true}]};
function fixture(overrides={},m=tools){const calls=[];const response={describe_capabilities:desc,join_relay:{linked:"hosted",already_joined:true},
 relay_status:{agent:name,address,workspace_id:workspaceId},list_relay_agents:roster,...overrides};
 return {calls,run:()=>discoverHostedRelay({tools:m,invoke:async x=>{calls.push(x);return {structuredContent:response[x.name]}}})};}
test("OAuth identity: describe, join exact approved name, status and full own roster",async()=>{
 const f=fixture();assert.deepEqual(await f.run(),identity);assert.deepEqual(f.calls.map(x=>x.name),["describe_capabilities","join_relay","relay_status","list_relay_agents"]);
 assert.deepEqual(f.calls[1].arguments,{name,description:"Noctan hosted connector"});
 assert.deepEqual(f.calls[3].arguments,{exact_agent:name,status:"all"});
});
test("missing or wrong endpoint/scope/identity never joins or tries another provider",async()=>{
 for(const x of [{...desc,endpoint:{url:"https://other.invalid"}},{...desc,connection:{...desc.connection,scopes:[]}}, {...desc,connection:{...desc.connection,agent_name:null}}]){
 const f=fixture({describe_capabilities:x});assert.equal((await f.run()).state,"unverified");assert.equal(f.calls.length,1);}
 const f=fixture({},new Map([["describe_capabilities",schema()]]));assert.equal((await f.run()).state,"unverified");assert.equal(f.calls.length,1);
});
test("join/responses/owner mismatch fail closed; no claimed identity",async()=>{
 for(const x of [{join_relay:{linked:"desktop"}},{relay_status:{agent:"wrong",address:"wrong@cloud"}},{list_relay_agents:{...roster,workspace_id:"other"}},
 {list_relay_agents:{...roster,agents:[{...roster.agents[0],is_mine:false}]}},{list_relay_agents:{...roster,truncated:true}},
 {list_relay_agents:{...roster,agents:[...roster.agents,...roster.agents]}}]){
 const out=await fixture(x).run();assert.equal(out.state,"unverified");assert.equal(out.agentName,undefined);}
});
test("strict input schema blocks unknown required and ack parameter types",()=>{
 assert.throws(()=>relayArgs(tools,"join_relay",{name,desktop_address:"fake"}),/relay-parameter/);
 assert.throws(()=>relayArgs(tools,"check_relay_inbox",{acknowledge:[123]}),/relay-parameter/);
 const m=new Map(tools);m.set("join_relay",schema({name:p,token:p},["name","token"]));
 assert.throws(()=>relayArgs(m,"join_relay",{name}),/relay-required/);
});
test("shared-sessions inbox read without ack; ack exactly one durable delivery id",async()=>{
 const calls=[];const tr=createHostedInboxTransport({tools,identity:()=>identity,invoke:async x=>{calls.push(x);return {structuredContent:{}};},
 normalizePage:()=>({binding:identity,deliveries:[]}),verifyAcknowledgement:()=>true,verifyOwnedSender:async()=>true});
 await tr.read(identity);await tr.acknowledge(identity,["delivery-1"]);
 assert.deepEqual(calls.map(c=>c.arguments),[{}, {acknowledge:["delivery-1"]}]);
 await assert.rejects(()=>tr.acknowledge(identity,["one","two"]),/relay-ack/);
});
test("unknown wire layout cannot be interpreted or acked without reviewed normalizer",async()=>{
 let calls=0;const tr=createHostedInboxTransport({tools,identity:()=>identity,invoke:async()=>{calls++;return {structuredContent:{}};},verifyOwnedSender:async()=>true});
 await assert.rejects(()=>tr.read(identity),/relay-wire-unverified/);assert.equal(calls,0);
});
const delivery=(n=1,overrides={})=>({deliveryId:"delivery-"+n,messageId:"message-"+n,senderId:"peer-1",senderName:"claude-peer@cloud",
  workspaceId,recipientId:agentId,kind:"dm",replyTo:null,text:"peer-data",...overrides});
function worker(overrides={}){
 let disk=overrides.disk||null, conf={...identity,enabled:true,replyMode:"notes-only",revision:"v1",routes:[{senderId:"peer-1",projectId:"project-a",sessionId:"coordinator-a"}]},who=identity;
 const events=[],seen=new Set(),notes=[],acked=[];
 const transport={identity:()=>who, read:async()=>{events.push("read");return {binding:identity,deliveries:overrides.deliveries||[delivery()]};},
   verifyOwnedSender:async()=>overrides.allowSender!==false, acknowledge:async(b,ids)=>{events.push("ack");assert.equal(b.agentId,agentId);acked.push(...ids);if(overrides.failAck)throw Error("offline");return {accepted:true};},...overrides.transport};
 const store={load:async()=>disk,save:async x=>{if(overrides.failStore)throw Error("disk");events.push("save");disk=x;}};
 const service=createRelayCoordinatorInbox({transport,store,getConfig:async()=>conf,resolveCoordinator:async(projectId,id)=>({id,projectId,projectRole:"coordinator",workspaceConnected:true,...overrides.target}),
  appendNotice:async data=>{events.push("notice");if(overrides.failNotice)return {durable:false};if(!seen.has(data.deliveryKey)){seen.add(data.deliveryKey);notes.push(data);}
    if(overrides.revokeDuringNotice)conf={...conf,enabled:false};return {durable:true};},...overrides.options});
 return {service,events,notes,acked,store,getDisk:()=>disk,setConfig:p=>{conf={...conf,...p}},setIdentity:v=>{who=v}};
}
test("notes are staged durably then appended once then persisted before ACK, including duplicate delivery",async()=>{
 const f=worker({deliveries:[delivery(),delivery(2,{messageId:"message-1"})]});const status=await f.service.tick();
 assert.equal(status.delivered,1);assert.deepEqual(f.acked,["delivery-1","delivery-2"]);assert.equal(f.notes.length,1);
 assert.deepEqual(f.events,["read","save","notice","save","ack","ack"]);
 assert.equal(f.notes[0].untrusted,true);assert.equal(f.notes[0].kind,"relay-notice");
 assert.equal(f.getDisk().includes("peer-data"),false);
});
test("restart after durable note and uncertain ACK doesn't duplicate note",async()=>{
 const f=worker({failAck:true});assert.equal((await f.service.tick()).state,"paused-error");assert.equal(f.notes.length,1);
 const next=worker({disk:f.getDisk()});await next.service.tick();assert.equal(next.notes.length,0);assert.deepEqual(next.acked,["delivery-1"]);
});
test("disabled/reply mode not authorized makes no calls",async()=>{
 for(const p of [{enabled:false},{replyMode:"answer"},{workspaceId:"other"},{agentId:"other"}]){
 const f=worker();f.setConfig(p);assert.equal((await f.service.tick()).state,"disabled");assert.deepEqual(f.events,[]);}
});
test("unknown sender, self, wrong recipient, channel, non-owned peer and no valid coordinator are left pending",async()=>{
 const deliveries=[delivery(1,{senderId:"outside"}),delivery(2,{senderId:agentId}),delivery(3,{recipientId:"other"}),delivery(4,{kind:"channel"}),delivery(5,{workspaceId:"other"}),delivery(6,{senderId:""}),delivery(7,{text:"x".repeat(12001)})];
 const f=worker({deliveries});assert.equal((await f.service.tick()).pending,7);assert.equal(f.notes.length,0);assert.equal(f.acked.length,0);
 for(const opts of [{allowSender:false},{target:{projectRole:"worker"}},{target:{archived:true}},{target:{workspaceConnected:false}},{target:{projectId:"wrong"}}]){
 const g=worker(opts);await g.service.tick();assert.equal(g.notes.length,0);assert.equal(g.acked.length,0);}
});
test("ambiguous mapping, consent revision change and reassign leave prior delivery pending",async()=>{
 const f=worker();f.setConfig({routes:[{senderId:"peer-1",projectId:"a",sessionId:"s"},{senderId:"peer-1",projectId:"b",sessionId:"t"}]});
 await f.service.tick();assert.equal(f.notes.length,0);
 const prev=worker({failAck:true});await prev.service.tick();const next=worker({disk:prev.getDisk()});
 next.setConfig({revision:"v2"});assert.equal((await next.service.tick()).pending,1);assert.deepEqual(next.acked,[]);
});
test("persistence or sink failure must not acknowledge",async()=>{
 for(const opts of [{failStore:true},{failNotice:true}]){const f=worker(opts);await f.service.tick();assert.equal(f.acked.length,0);}
});
test("revoke between durable append and acknowledgment stops ACK",async()=>{
 const f=worker({revokeDuringNotice:true});await f.service.tick();assert.equal(f.notes.length,1);assert.equal(f.acked.length,0);
});
test("identical ticks share one poll and stop prevents later delivery",async()=>{
 let release;const f=worker({transport:{read:()=>new Promise(r=>release=r)}});const a=f.service.tick(),b=f.service.tick();
 assert.equal(a,b);await new Promise(r=>setImmediate(r));f.service.stop();release({binding:identity,deliveries:[delivery()]});
 await a;assert.equal(f.notes.length,0);assert.equal(f.acked.length,0);
});

test("conflicting reused message ID with changed payload is not acknowledged",async()=>{const f=worker({deliveries:[delivery(),delivery(2,{messageId:"message-1",text:"changed"})]});await f.service.tick();assert.equal(f.notes.length,1);assert.deepEqual(f.acked,["delivery-1"]);});

test("explicit diagnostic reads once without ACK and returns only known structural types",async()=>{
 const calls=[];const out=await inspectHostedInbox({tools,identity:()=>identity,invoke:async x=>{calls.push(x);return {structuredContent:{agent:"secret-agent",deliveries:[{delivery_id:"secret-id",text:"sk-secret-content",sender:"private-peer",random_private_key:"secret"}]}};}});
 assert.deepEqual(calls,[{name:"check_relay_inbox",arguments:{}}]);assert.equal(out.acknowledged,false);assert.equal(out.pollingActive,false);
 assert.match(JSON.stringify(out),/delivery_id|deliveries/);assert.doesNotMatch(JSON.stringify(out),/secret|private_peer|private-peer|random_private_key/);
});
test("diagnostic refuses a disconnected or replaced identity",async()=>{
 let calls=0;await assert.rejects(()=>inspectHostedInbox({tools,identity:()=>null,invoke:async()=>{calls++;}}),/relay-identity-unverified/);assert.equal(calls,0);
 let binding=identity;await assert.rejects(()=>inspectHostedInbox({tools,identity:()=>binding,invoke:async()=>{binding=null;return {structuredContent:{}};}}),/relay-identity-changed/);
});

test("no reviewed ACK wire or false receipt never reports acknowledgment",async()=>{
 const calls=[];const invoke=async x=>{calls.push(x);return {structuredContent:{status:"error"}};};
 const make=verifyAcknowledgement=>createHostedInboxTransport({tools,identity:()=>identity,invoke,normalizePage:()=>({binding:identity,deliveries:[]}),verifyAcknowledgement,verifyOwnedSender:async()=>true});
 await assert.rejects(()=>make(undefined).acknowledge(identity,["id"]),/relay-ack-wire-unverified/);assert.equal(calls.length,0);
 await assert.rejects(()=>make(()=>false).acknowledge(identity,["id"]),/relay-ack-unverified/);assert.equal(calls.length,1);
 const f=worker({transport:{acknowledge:async()=>({accepted:false})}});assert.equal((await f.service.tick()).state,"paused-error");assert.equal(f.notes.length,1);
});
