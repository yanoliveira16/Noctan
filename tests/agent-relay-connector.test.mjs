import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createAgentRelay, RELAY_RESOURCE, relayRequestAllowed, decideApproval } from "../agent-relay-connector.mjs";

const ISSUER="https://agentrelay.com/cloud";
const PRM=ISSUER+"/.well-known/oauth-protected-resource/cloud/api/v1/mcp/shared-sessions";
const METADATA={
 issuer:ISSUER,authorization_endpoint:ISSUER+"/oauth/authorize",token_endpoint:ISSUER+"/api/oauth/token",
 registration_endpoint:ISSUER+"/api/oauth/register",revocation_endpoint:ISSUER+"/api/oauth/revoke",
 response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token"],
 token_endpoint_auth_methods_supported:["none"],code_challenge_methods_supported:["S256"],
 authorization_response_iss_parameter_supported:true,client_id_metadata_document_supported:false
};
const resource={resource:RELAY_RESOURCE,authorization_servers:[ISSUER],scopes_supported:["relay:mcp","relay:agents"]};
const challenge='Bearer realm="Relay", resource_metadata="'+PRM+'", scope="relay:mcp"';
const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json",...headers}});
function fixture({badIssuer=false,failRevoke=false,failDelete=false,clock=()=>Date.now(),hosted=false}={}) {
 const str={type:"string"}, schema=(name,properties={},required=[])=>({name,inputSchema:{type:"object",properties,required}});
 const hostedTools=[schema("describe_capabilities"),schema("join_relay",{name:str,description:str},["name"]),schema("relay_status"),
  schema("list_relay_agents",{exact_agent:str,status:{...str,enum:["all","live","offline"]}}),schema("check_relay_inbox",{acknowledge:{type:"array",items:str}})];
 const hostedName="mock-noctan", hostedAddress="mock-noctan@cloud-1";
 const hostedResponses={describe_capabilities:{endpoint:{url:RELAY_RESOURCE},connection:{auth_mode:"oauth",scopes:["relay:mcp"],agent_name:hostedName},
  workspace:{workspace_id:"workspace-1"},groups:[{id:"relay_messaging",status:"available",tools:hostedTools.map(t=>t.name)}]},
  join_relay:{linked:"hosted"},relay_status:{agent:hostedName,address:hostedAddress},
  list_relay_agents:{workspace_id:"workspace-1",truncated:false,agents:[{name:hostedName,address:hostedAddress,agent_id:"mock-id",is_mine:true}]},
  check_relay_inbox:{deliveries:[]}};
 let storage=null, authUrl, token="fake-access", calls=[];
 const fetchImpl=async(input,init={})=>{
   const url=new URL(input instanceof Request? input.url:input);
   const headers=new Headers(init.headers);
   const method=init.method||"GET";
   calls.push({url:url.href,method,body:init.body,authorization:headers.get("authorization"),redirect:init.redirect});
   if (url.href===PRM) return json(badIssuer?{...resource,authorization_servers:["https://fake.invalid"]}:resource);
   if (url.href.includes(".well-known") && url.href.startsWith("https://agentrelay.com/")) return json(METADATA);
   if (url.href===METADATA.registration_endpoint) {
     const reg=JSON.parse(init.body);
     assert.equal(reg.scope,"relay:mcp");
     assert.equal(reg.token_endpoint_auth_method,"none");
     return json({...reg,client_id:"mock-client"},201);
   }
   if (url.href===METADATA.token_endpoint) {
     const form=new URLSearchParams(init.body);
     assert.equal(form.get("resource"),RELAY_RESOURCE);
     assert.equal(form.get("client_id"),"mock-client");
     if(form.get("grant_type")==="authorization_code"){
       assert.equal(form.get("code"),"fake-code");
       assert.equal(form.get("redirect_uri"),"http://127.0.0.1:4177/api/connectors/agent-relay/callback");
       assert.equal(createHash("sha256").update(form.get("code_verifier")).digest("base64url"),authUrl.searchParams.get("code_challenge"));
     }
     return json({access_token:token,refresh_token:"fake-refresh",token_type:"Bearer",scope:"relay:mcp"});
   }
   if (url.href===METADATA.revocation_endpoint) {
     return new Response(null,{status:failRevoke?500:200});
   }
   if (url.href!==RELAY_RESOURCE) throw Error("unexpected endpoint: "+url.href);
   if(headers.get("authorization")!=="Bearer "+token) return json({error:"unauthorized"},401,{"www-authenticate":challenge});
   if(method==="GET"||method==="DELETE") return new Response(null,{status:405});
   const msg=JSON.parse(init.body);
   if(msg.method==="notifications/initialized") return new Response(null,{status:202});
   const result=msg.method==="initialize"?{protocolVersion:msg.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"MockRelay",version:"1.0"}}:
     msg.method==="tools/list"?{tools:hosted?hostedTools:[{name:"list_agents",description:"List agents",inputSchema:{type:"object",properties:{}}}]}:
     msg.method==="tools/call"?hosted?{content:[{type:"text",text:JSON.stringify(hostedResponses[msg.params.name])}],structuredContent:hostedResponses[msg.params.name]}:{content:[{type:"text",text:"mock result"}]}:null;
   assert.ok(result,"unexpected "+msg.method);
   return json({jsonrpc:"2.0",id:msg.id,result});
 };
 const store={load:async()=>storage,save:async s=>{storage=s},remove:async()=>{if(failDelete) throw Error("locked"); storage=null}};
 const newRelay=()=>createAgentRelay({port:4177,store,fetchImpl,now:clock});
 const relay=newRelay();
 const begin=async()=>{
   const result=await relay.connect(); assert.equal(result.status,"connecting",JSON.stringify(result));
   authUrl=new URL(result.authorizationUrl);
   assert.equal(authUrl.origin+authUrl.pathname,METADATA.authorization_endpoint);
   assert.equal(authUrl.searchParams.get("scope"),"relay:mcp");
   assert.equal(authUrl.searchParams.get("resource"),RELAY_RESOURCE);
   assert.equal(authUrl.searchParams.get("code_challenge_method"),"S256");
   return new URLSearchParams({state:authUrl.searchParams.get("state"),iss:ISSUER,code:"fake-code"});
 };
 return {relay,begin,newRelay,calls,storage:()=>storage,expire:()=>{token="fake-access-renewed"},allowRevoke:()=>{failRevoke=false},allowDelete:()=>{failDelete=false}};
}
test("actual SDK DCR, PKCE and handshake, scoped proxy tool and revoke",async()=>{
 const f=fixture(); const cb=await f.begin();
 assert.equal(f.storage(),null);
 assert.equal(f.relay.definition(),undefined);
 const wrong=new URLSearchParams(cb);wrong.set("state","bad");
 assert.equal(await f.relay.callback(wrong),false);
 const foreign=new URLSearchParams(cb);foreign.set("iss","https://evil.invalid");
 assert.equal(await f.relay.callback(foreign),false);
 assert.equal(await f.relay.callback(cb),true);
 assert.equal(await f.relay.callback(cb),false);
 assert.equal(f.relay.status().status,"connected");
 assert.deepEqual(f.relay.status().tools,[{name:"list_agents"}]);
 assert.equal(JSON.stringify(f.relay.status()).includes("fake-access"),false);
 assert.ok(f.storage().includes("fake-access"));
 const cap=f.relay.definition().headers.Authorization;
 assert.equal(f.relay.acceptsProxy(cap),true);
 assert.equal(f.relay.acceptsProxy("Bearer fake-access"),false);
 const [a,b]=InMemoryTransport.createLinkedPair();
 const proxy=await f.relay.proxyServer(); await proxy.connect(b);
 const client=new Client({name:"test",version:"1"});
 await client.connect(a); assert.equal((await client.listTools()).tools[0].name,"list_agents");
 assert.deepEqual((await client.callTool({name:"list_agents",arguments:{}})).content,[{type:"text",text:"mock result"}]);
 await client.close(); await proxy.close();
 assert.equal((await f.relay.disconnect()).status,"disconnected");
 assert.equal(f.storage(),null); assert.equal(f.relay.acceptsProxy(cap),false);
 assert.equal(f.calls.filter(c=>c.url===METADATA.revocation_endpoint).length,2);
 assert.ok(f.calls.every(c=>c.redirect==="error"));
});
test("persistent login only restores after authenticated tool listing, without extra DCR",async()=>{
 const f=fixture(); await f.relay.callback(await f.begin());
 const next=f.newRelay();
 assert.equal(next.status().status,"disconnected");
 assert.equal((await next.restore()).status,"connected");
 assert.equal(f.calls.filter(c=>c.url===METADATA.registration_endpoint).length,1);
 await next.disconnect(); await f.relay.disconnect();
});
test("expired bearer refreshes through SDK without new browser or registration",async()=>{
 const f=fixture(); await f.relay.callback(await f.begin());
 f.expire();const next=f.newRelay();assert.equal((await next.restore()).status,"connected");
 assert.equal(f.calls.filter(c=>c.url===METADATA.registration_endpoint).length,1);
 assert.ok(f.calls.some(c=>c.url===METADATA.token_endpoint&&new URLSearchParams(c.body).get("grant_type")==="refresh_token"));
 assert.ok(f.storage().includes("fake-access-renewed"));
 await next.disconnect(); await f.relay.disconnect();
});
test("malicious metadata denied before registration or token requests",async()=>{
 const f=fixture({badIssuer:true});
 assert.equal((await f.relay.connect()).status,"error");
 assert.ok(!f.calls.some(c=>c.url.includes("fake.invalid")||c.url===METADATA.registration_endpoint));
 assert.equal(f.storage(),null);
});
test("expired callback and disconnect prevent replay",async()=>{
 let now=0;const f=fixture({clock:()=>now});const cb=await f.begin();now=600001;
 assert.equal(f.relay.status().status,"error");
 assert.equal(await f.relay.callback(cb),false);
 await f.relay.disconnect(); assert.equal(await f.relay.callback(cb),false);
 assert.equal(f.calls.filter(c=>c.url===METADATA.token_endpoint).length,0);
});
test("revocation failure reports local disconnect and deletes credentials",async()=>{
 const f=fixture({failRevoke:true});await f.relay.callback(await f.begin());
 const out=await f.relay.disconnect();assert.equal(out.status,"disconnected");
 assert.match(out.message,/revogação remota/);assert.equal(f.storage(),null);
 assert.equal(out.code,"revocation-warning"); assert.equal(f.relay.status().code,"revocation-warning");
 assert.equal((await f.relay.connect()).code,"revocation-warning");
 f.allowRevoke(); const retry=await f.relay.disconnect(); assert.equal(retry.status,"disconnected"); assert.equal(retry.code,undefined);
});

test("local-delete failure is explicit, blocks reconnect, and retry clears protected file",async()=>{
 const f=fixture({failDelete:true}); await f.relay.callback(await f.begin());
 const cap=f.relay.definition().headers.Authorization;
 const failed=await f.relay.disconnect(); assert.equal(failed.status,"error"); assert.equal(failed.code,"local-delete-failed");
 assert.equal(f.relay.status().code,"local-delete-failed"); assert.equal(f.relay.acceptsProxy(cap),false);
 assert.ok(f.storage()); assert.equal((await f.relay.connect()).code,"local-delete-failed");
 f.allowDelete();const retry=await f.relay.disconnect();assert.equal(retry.status,"disconnected");
 assert.equal(retry.code,undefined);assert.equal(f.storage(),null);
});
test("external Origin, rebinding, remote addresses and unsafe POST are rejected; callback is state-bound",()=>{
 const req=(headers={},method="POST",address="127.0.0.1")=>({method,socket:{remoteAddress:address},headers:{host:"127.0.0.1:4177","content-type":"application/json",...headers}});
 assert.equal(relayRequestAllowed(req({origin:"https://evil.invalid"}),4177,"api"),false);
 assert.equal(relayRequestAllowed(req({host:"rebinding.invalid:4177"}),4177,"api"),false);
 assert.equal(relayRequestAllowed(req({},"POST","10.0.0.1"),4177,"api"),false);
 assert.equal(relayRequestAllowed(req({"sec-fetch-site":"cross-site"}),4177,"api"),false);
 assert.equal(relayRequestAllowed(req({"content-type":"text/plain"}),4177,"api"),false);
 assert.equal(relayRequestAllowed(req({origin:"http://127.0.0.1:4177"}),4177,"proxy"),false);
 assert.equal(relayRequestAllowed(req({origin:"http://127.0.0.1:4177"}),4177,"api"),true);
 assert.equal(relayRequestAllowed(req({}),4177,"proxy"),true);
 assert.equal(relayRequestAllowed(req({origin:"https://agentrelay.com"},"GET"),4177,"callback"),true);
 assert.equal(relayRequestAllowed(req({origin:"https://agentrelay.com"},"POST"),4177,"callback"),false);
});
test("same-session concurrent general and Relay approvals never let Allow All approve Relay",async()=>{
 const approvals=new Map(), active=new Map([["session",{}]]);
 const decisions=[];let persisted=0;
 function add(id,individual,sessionId="session"){approvals.set(id,{individual,sessionId,decide(allow){decisions.push([id,allow]);approvals.delete(id)}})}
 add("relay",true);add("general",false);add("second-general",false);add("different",false,"other");
 const attempt=await decideApproval({approvals,active,input:{id:"relay",allow:true,bypassAll:true},persistBypass:async()=>persisted++});
 assert.equal(attempt.status,409); assert.equal(persisted,0); assert.equal(approvals.has("relay"),true);
 const out=await decideApproval({approvals,active,input:{id:"general",allow:true,allowAll:true},persistBypass:async()=>persisted++});
 assert.equal(out.status,200); assert.equal(active.get("session").autoApproveAll,true);
 assert.deepEqual(decisions,[["general",true],["second-general",true]]);
 assert.equal(approvals.has("relay"),true);assert.equal(approvals.has("different"),true);
 const single=await decideApproval({approvals,active,input:{id:"relay",allow:true},persistBypass:async()=>persisted++});
 assert.equal(single.status,200);assert.deepEqual(decisions.at(-1),["relay",true]);assert.equal(approvals.has("relay"),false);
 add("relay2",true);add("general2",false);
 await decideApproval({approvals,active,input:{id:"general2",allow:true,bypassAll:true},persistBypass:async()=>persisted++});
 assert.equal(persisted,1);assert.equal(approvals.has("relay2"),true);
});
// Route/library wiring contract; tested as source because full Noctan server spawns native helpers.
import { readFileSync } from "node:fs";
test("Noctan serves the UI and both providers use only scoped relay proxy; package includes connector",()=>{
 const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
 const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
 assert.ok(pkg.build.files.includes("agent-relay-connector.mjs"));
 assert.ok(pkg.build.files.includes("agent-relay-hosted.mjs"));
 assert.ok(server.includes('"/connectors.js": "connectors.js"'));
 assert.ok(server.includes('...relayDefinition()'));
 assert.equal(server.split("!relayTool(toolName)").length-1,2);
 assert.ok(server.includes("agentRelay.acceptsProxy(req.headers.authorization)"));
 assert.ok(server.includes("relayRequestAllowed(req, PORT, kind)"));
 assert.ok(server.includes("await decideApproval({ approvals, active"));
 assert.equal(server.split("sessionId: id, individual,").length-1,2);
 assert.ok(server.includes("saveSecret(value, relaySecretFile)"));
 assert.ok(server.includes('agentRelay.callback(url.searchParams)'));
});

test("actual SDK hosted identity uses approved OAuth name and verifies offline roster; no inbox or second grant on connect",async()=>{
 const f=fixture({hosted:true});assert.equal(await f.relay.callback(await f.begin()),true);
 const status=f.relay.status();assert.equal(status.identityState,"verified");assert.equal(status.agentName,"mock-noctan");
 assert.equal(status.agentAddress,"mock-noctan@cloud-1");assert.equal(status.workspaceId,"workspace-1");assert.equal(status.agentId,"mock-id");
 assert.equal(status.delivery,"polling-only");assert.equal(status.inboxAvailable,true);
 const calls=f.calls.filter(c=>c.url===RELAY_RESOURCE&&c.method==="POST").map(c=>JSON.parse(c.body)).filter(m=>m.method==="tools/call");
 assert.deepEqual(calls.map(c=>c.params.name),["describe_capabilities","join_relay","relay_status","list_relay_agents"]);
 assert.deepEqual(calls[1].params.arguments,{name:"mock-noctan",description:"Noctan hosted connector"});
 const diag=await f.relay.inspectInbox();assert.equal(diag.status,"observed-shape-only");assert.equal(diag.acknowledged,false);assert.equal(diag.pollingActive,false);
 const transport=f.relay.hostedInboxTransport((raw,binding)=>({binding,deliveries:raw.deliveries}));
 assert.deepEqual((await transport.read(transport.identity())).deliveries,[]);
 await f.relay.disconnect();assert.equal(transport.identity(),null);
 await assert.rejects(()=>transport.read({workspaceId:"workspace-1",agentName:"mock-noctan",agentId:"mock-id"}),/relay-identity-changed/);
});
