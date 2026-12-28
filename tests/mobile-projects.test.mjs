import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {Readable} from "node:stream";
import {mobileProjectRoute,authenticateMobileBearer,projectProxyHeaders,isAuthorizedMobileProjectRequest,validateMobileProjectBody,readMobileProjectBody,matchesExpectedProjectMembership} from "../mobile-project-access.mjs";
const token="fixture-token-not-real-0123456789ABCDEFG";
test("explicit project route whitelist, no import, plugin, traversal or alternate verbs",()=>{
  for(const [method,url] of [["GET","/api/projects"],["POST","/api/projects"],["GET","/api/projects/p"],["PATCH","/api/projects/p"],["GET","/api/projects/p/board"],["POST","/api/projects/p/coordinator"],["POST","/api/projects/p/proposals"],["POST","/api/projects/p/dispatch"],["POST","/api/sessions/s/project"]])assert.ok(mobileProjectRoute(method,url));
  for(const [method,url] of [["POST","/api/projects/import/preview"],["POST","/api/projects/import/confirm"],["GET","/api/projects/import"],["GET","/api/projects/p/dispatch"],["DELETE","/api/projects/p"],["PATCH","/api/projects/p/board"],["GET","/api/projects/%2e%2e/board"],["GET","/x/../api/projects"],["GET","/api/projects/p/board?x=1"],["GET","/api/projects/p%2fq/board"],["POST","/api/connectors/agent-relay/inbox-configure"]])assert.equal(mobileProjectRoute(method,url),null);
});
test("Bearer verified, wrong/old/absent bearer refused",()=>{
  assert.equal(authenticateMobileBearer("Bearer "+token,token),true);
  for(const a of ["","Bearer "+token+"x","BearER "+token,"Bearer old-token-does-not-match-0123456789"])assert.equal(authenticateMobileBearer(a,token),false);
});
test("spoof header removed on ALL routes; exact private authority only loopback and no Origin",()=>{
  const spoof={"X-Noctan-Mobile-Project":"forged",authorization:"Bearer "+token,origin:"file://",host:"bad"};
  const basic=projectProxyHeaders(spoof);assert.deepEqual(basic,{host:"127.0.0.1:4177"});
  const authenticated=projectProxyHeaders(spoof,true);
  assert.notEqual(authenticated["x-noctan-mobile-project"],"forged");
  assert.equal(authenticated.authorization,undefined);assert.equal(authenticated.origin,undefined);
  const req={method:"POST",url:"/api/projects/p/dispatch",headers:authenticated,socket:{remoteAddress:"127.0.0.1"}};
  assert.equal(isAuthorizedMobileProjectRequest(req),true);
  for(const r of [
    {...req,headers:basic},{...req,headers:{...authenticated,origin:"http://evil.example"}},{...req,headers:{...authenticated,host:"evil.example"}},
    {...req,socket:{remoteAddress:"10.0.0.9"}},{...req,url:"/api/projects/import/confirm"},{...req,url:"/api/connectors/agent-relay/inbox-configure"},{...req,method:"GET"}])
    assert.equal(isAuthorizedMobileProjectRequest(r),false);
});
test("mobile cannot connect workspace, send raw state, fake project role or hidden dispatch token",()=>{
  assert(validateMobileProjectBody("create",{name:"A",repo:"owner/a",shareThreadContext:false}));
  assert(validateMobileProjectBody("edit",{context:"approved",archived:false}));
  for(const b of [{name:"A",workspace:"C:/work"},{name:"A",id:"p"},{name:"A",context:5},{name:"A",providerKey:"fake"}])assert.equal(validateMobileProjectBody("create",b),false);
  const body={ids:["task-1"],model:{provider:"openai",model:"gpt-test",effort:"low"},resumeOnRestart:false};
  assert(validateMobileProjectBody("dispatch",body));assert.equal(validateMobileProjectBody("dispatch",{...body,projectBatchToken:"forged"}),false);
  assert.equal(validateMobileProjectBody("dispatch",{...body,model:{...body.model,workspace:"wrong"}}),false);
  assert.equal(validateMobileProjectBody("move",{projectId:"p",sessionId:"foreign"}),false);
  assert.equal(validateMobileProjectBody("coordinator",{projectId:"p"}),false);
  assert(validateMobileProjectBody("move",{projectId:null}));
});
test("bounded UTF8 body and content type, no arbitrary path/fields",async()=>{
  const req=(v,type="application/json")=>Object.assign(Readable.from([Buffer.from(v)]),{headers:{"content-type":type}});
  assert.deepEqual(JSON.parse(await readMobileProjectBody(req('{"name":"P"}'),"create")),{name:"P"});
  await assert.rejects(readMobileProjectBody(req('{"name":"P"}',"text/plain")));
  await assert.rejects(readMobileProjectBody(req('{"name":"P","workspace":"C:/bad"}'),"create"));
  await assert.rejects(readMobileProjectBody(req("x".repeat(512*1024+1)),"create"));
});
const src=readFileSync(new URL("../mobile/android/app/src/main/assets/mobile-projects.js",import.meta.url),"utf8");
const ctx=vm.createContext({console,setTimeout,confirm:()=>true,Date});
vm.runInContext(src,ctx);const ui=ctx.NoctanMobileProjects;
test("swipe only horizontal right, same membership persisted replies; agent/system/old excluded",()=>{
  assert(ui.horizontalReply(70,10));assert(!ui.horizontalReply(50,0));assert(!ui.horizontalReply(70,80));assert(!ui.horizontalReply(-85,3));
  const session={id:"s",projectId:"p",projectAssignedAt:"2026-12-27T00:00:00Z"};
  const m={role:"assistant",at:"2026-12-27T00:01:00Z",text:"real",editedAt:null};
  const ref=ui.replySelector(m,1,session);
  assert.deepEqual(JSON.parse(JSON.stringify(ref)),{sessionId:"s",projectId:"p",index:1,at:m.at,role:"assistant",editedAt:null});
  assert.equal(ui.replySelector({...m,at:"2026-12-26T00:00:00Z"},1,session),null);
  assert.equal(ui.replySelector({...m,kind:"relay-notice"},1,session),null);
  assert.equal(ui.replySelector({...m,role:"system"},1,session),null);
  assert.equal(ui.replySelector({...m,at:null},1,session),null);
  assert(ui.replyMatchesSession(ref,session));assert(!ui.replyMatchesSession(ref,{...session,id:"another"}));assert(!ui.replyMatchesSession(ref,{...session,projectId:"foreign"}));assert(!ui.replyMatchesSession(ref,{...session,projectAssignedAt:"2026-12-28T00:00:00Z"}));
});
class El {
  constructor(tag,id){this.tag=tag;this.id=id;this.children=[];this.textContent="";this.hidden=false;this.style={};this.value="";this.checked=false;this.listeners={};this.disabled=false;}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=items;}
  setAttribute(){}
  get lastChild(){return this.children.at(-1);}
  showModal(){this.open=true;}close(){this.open=false;}
  addEventListener(name,fn){this.listeners[name]=fn;}
}
const all=(node,p)=>[...(p(node)?[node]:[]),...node.children.flatMap(n=>all(n,p))];
test("touch swipe fires once, vertical scroll/cancel/links do not hijack",()=>{
 const el=new El("div");let fired=0;ui.mountReplyGesture(el,()=>fired++);
 const event=(x,y,opts={})=>({pointerId:1,pointerType:"touch",isPrimary:true,clientX:x,clientY:y,target:{closest:()=>null},...opts});
 el.listeners.pointerdown(event(0,0));el.listeners.pointermove(event(20,80));el.listeners.pointerup(event(90,90));assert.equal(fired,0);
 el.listeners.pointerdown(event(0,0));el.listeners.pointermove(event(50,2));assert.notEqual(el.style.transform,"");el.listeners.pointerup(event(70,1));assert.equal(fired,1);assert.equal(el.style.transform,"");
 el.listeners.pointerdown(event(0,0,{target:{closest:()=>true}}));el.listeners.pointerup(event(80,0));assert.equal(fired,1);
 el.listeners.pointerdown(event(0,0));el.listeners.pointercancel();el.listeners.pointerup(event(80,0));assert.equal(fired,1);
});
test("real mobile UI board selects explicit project and awaits real dispatch result; artifacts/PRs/context",async()=>{
  const nodes=new Map(),doc={createElement:tag=>new El(tag),getElementById:id=>{if(!nodes.has(id))nodes.set(id,new El("div",id));return nodes.get(id);}};
  const p={id:"p",name:"Projeto",workspaceConnected:true,repo:"owner/demo",context:"Contexto real",instructions:"Só deste",shareThreadContext:true};
  const b={projectId:"p",coordinatorId:"project-coordinator-p",model:{provider:"openai",model:"gpt-test",effort:"low"},threads:[{id:"task-1",title:"Tarefa real",role:"worker",queued:true,status:"waiting",pendingPrompt:"Proposta"}],artifacts:[{name:"valid.png",url:"/api/attachments/valid.png"},{name:"bad",url:"https://evil"}],pullRequests:[{url:"https://github.com/owner/demo/pull/1",number:"1",state:"MERGED"},{url:"https://github.com/other/repo/pull/2",number:"2",state:"OPEN"}],limit:{blocked:0}};
  const calls=[];let thread,project,pr,artifact,allowConfirm=false;
  const api=async(path,opt)=>{calls.push([path,opt]);const data=path==="/api/projects"?[p]:path.endsWith("/board")?b:path.endsWith("/dispatch")?{projectId:"p",accepted:["task-1"]}:path.endsWith("/coordinator")?{projectId:"p",sessionId:"project-coordinator-p"}:p;return {json:async()=>data};};
  const view=ui.createProjects({doc,api,isBusy:()=>false,newThread:id=>project=id,openThread:(id,scope)=>thread=[id,scope],sessionSummary:()=>[],refreshSessions:async()=>{},closeSidebar:()=>{},downloadArtifact:(...a)=>artifact=a,openPr:url=>pr=url,confirmAction:()=>allowConfirm});
  await view.showDirectory();
  const root=doc.getElementById("mobileProjectContent");
  const byText=s=>all(root,n=>n.textContent===s)[0];
  assert(byText("Projeto"));await view.showProject("p");
  await byText("Nova conversa").onclick();assert.equal(project,"p");
  await view.showProject("p");await byText("Tarefa real").onclick();assert.deepEqual(thread,["task-1","p"]);
  await view.showProject("p");byText("Tarefas").onclick();
  const check=all(root,n=>n.type==="checkbox")[0];check.checked=true;check.onchange();await byText("Disparar 1 tarefa(s)").onclick();
  assert.equal(calls.some(([path])=>path.endsWith("/dispatch")),false);
  allowConfirm=true;await byText("Disparar 1 tarefa(s)").onclick();
  const posted=calls.find(([path])=>path.endsWith("/dispatch"));
  assert.deepEqual(JSON.parse(posted[1].body),{ids:["task-1"],model:b.model,resumeOnRestart:false});
  await view.showProject("p");byText("Artefatos").onclick();assert(byText("valid.png"));assert(!byText("bad"));await byText("valid.png").onclick();assert.deepEqual(artifact,["valid.png","/api/attachments/valid.png"]);
  byText("PRs").onclick();assert(byText("Mesclado"));assert(!byText("PR #2"));await byText("PR #1").onclick();assert.equal(pr,"https://github.com/owner/demo/pull/1");
  byText("Contexto").onclick();assert(byText("Contexto real"));
  view.reset();assert.equal(view.getList().length,0);
});
test("actual Android HTML inline JS parses; safe project and quote integration, bridge scopes",()=>{
 const base=new URL("../mobile/android/app/src/main/",import.meta.url);
 const html=readFileSync(new URL("assets/index.html",base),"utf8");
 for(const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g))new vm.Script(m[1]);
 assert.match(html,/expectedProjectAssignedAt:state\.session\?\.projectAssignedAt\|\|null/);assert.match(html,/\.\.\.scope/);assert.match(html,/sendFollowUp\(prompt,attachments,replyTo,id,scope\)/);
 assert.match(html,/replyTo\.sessionId!==id\|\|!replyTools\.replyMatchesSession/);
 assert.match(html,/state\.drafts\.clear\(\)/);
 assert.match(html,/const changed=oldId!==id\|\|state\.explicitNew/);
 assert.match(html,/mobile-projects\.css/);assert.match(html,/mobile-projects\.js/);
 assert.match(html,/async function fetchArtifact\(name,url\)/);assert.match(html,/reader\.cancel\(\)/);assert.match(html,/window\.NoctanNative\.saveArtifact\(name,/);
 assert.match(html,/NoctanNative\.openGitHubPr\(url\)/);assert.match(html,/connectionEpoch/);
 const native=readFileSync(new URL("java/app/noctan/mobile/MainActivity.java",base),"utf8");assert.match(native,/shouldOverrideUrlLoading/);assert.match(native,/Intent\.ACTION_CREATE_DOCUMENT/);assert.match(native,/getContentResolver\(\)\.openOutputStream\(dest,"w"\)/);assert.match(native,/Intent\.ACTION_VIEW, Uri\.parse\(url\)/);assert.doesNotMatch(native,/saveArtifact\(String url/);
 const gateway=readFileSync(new URL("../mobile-gateway.mjs",import.meta.url),"utf8");
 assert.match(gateway,/authenticateMobileBearer\(auth,token\)/);
 assert.match(gateway,/projectProxyHeaders\(req.headers,Boolean\(route\)\)/);
 const srv=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
 assert.match(srv,/!isAuthorizedMobileProjectRequest\(req,PORT\)/);
 assert.match(srv,/canImportFrom\(/);
});

test("expected project membership: same id moved away/back, detached + legacy, stale follow-up rejects",()=>{
 const a={id:"s",projectId:"p",projectAssignedAt:"2026-12-27T00:00:00.000Z"};
 const b={sessionId:"s",projectId:"p",expectedProjectAssignedAt:a.projectAssignedAt};
 assert(matchesExpectedProjectMembership(a,b));
 assert(!matchesExpectedProjectMembership({...a,projectId:"q"},b));
 assert(!matchesExpectedProjectMembership({...a,projectAssignedAt:"2026-12-27T01:00:00.000Z"},b));
 assert(!matchesExpectedProjectMembership(null,b));
 assert(!matchesExpectedProjectMembership(a,{sessionId:"s",expectedProjectAssignedAt:a.projectAssignedAt}));
 assert(!matchesExpectedProjectMembership(a,{...b,expectedProjectAssignedAt:null}));
 const d={id:"s",projectId:null,projectAssignedAt:null};
 assert(matchesExpectedProjectMembership(d,{sessionId:"s",projectId:null,expectedProjectAssignedAt:null}));
 assert(!matchesExpectedProjectMembership({...d,projectAssignedAt:a.projectAssignedAt},{sessionId:"s",projectId:null,expectedProjectAssignedAt:null}));
 assert(matchesExpectedProjectMembership(a,{sessionId:"s"})); // legacy unchanged
 const src=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
 const view=src.slice(src.indexOf("function sessionView(s)"),src.indexOf("// A run that died"));
 const ctx=vm.createContext({approvals:new Map(),active:new Map(),isNoisyAgentCrashMessage:()=>false,sessionAgentsView:()=>[],BOOT_ID:"fixture"});
 vm.runInContext(view,ctx);ctx.session=a;assert.equal(vm.runInContext("sessionView(session).projectAssignedAt",ctx),a.projectAssignedAt);
 const run=src.slice(src.indexOf("async function runAgent"),src.indexOf("  const requestedProjectId =",src.indexOf("async function runAgent")));
 assert(run.indexOf("matchesExpectedProjectMembership")<run.indexOf("projectStarting.add(id)"));
 const follow=src.slice(src.indexOf("async function pushLiveFollowUp"),src.indexOf("  running.segmentBreakRequested = true;",src.indexOf("async function pushLiveFollowUp")));
 assert(follow.indexOf("matchesExpectedProjectMembership")<follow.indexOf("await saveAttachments"));
 assert.match(follow,/active\.get\(id\)!==running\|\|!matchesExpectedProjectMembership/);
});
test("artifact stream or conversion after connection switch never previews or invokes native save",async()=>{
 const html=readFileSync(new URL("../mobile/android/app/src/main/assets/index.html",import.meta.url),"utf8");
 const fn=html.slice(html.indexOf("async function fetchArtifact("),html.indexOf("function openGitHubPr("));
 let previews=0,saves=0,cancels=0,phase="normal",streamed=false;
 const state={connectionEpoch:2};
 const ctx=vm.createContext({state,Blob,URL:{createObjectURL:()=>"blob:fixture",revokeObjectURL:()=>{}},
  window:{NoctanNative:{saveArtifact:()=>saves++}},
  $:()=>({addEventListener:()=>{},showModal:()=>previews++}),
  fileToDataUrl:async()=>{if(phase==="conversion")state.connectionEpoch++;return {dataUrl:"data:,fixture"};},
  api:async()=>({headers:new Map(),body:{getReader:()=>({read:async()=>{
   if(!streamed){streamed=true;if(phase==="stream")state.connectionEpoch++;return {done:false,value:new Uint8Array([1,2])};}
   return {done:true};
  },cancel:async()=>{cancels++},releaseLock:()=>{}})}})});
 vm.runInContext(fn,ctx);
 phase="stream";await assert.rejects(vm.runInContext('fetchArtifact("fixture.png","/api/attachments/fixture.png")',ctx),/Conexão mudou/);
 assert.equal(previews,0);assert.equal(saves,0);assert.equal(cancels,1);
 phase="conversion";streamed=false;await assert.rejects(vm.runInContext('fetchArtifact("fixture.txt","/api/attachments/fixture.txt")',ctx),/Conexão mudou/);
 assert.equal(saves,0);
 phase="normal";streamed=false;await vm.runInContext('fetchArtifact("fixture.txt","/api/attachments/fixture.txt")',ctx);assert.equal(saves,1);
 streamed=false;await vm.runInContext('fetchArtifact("fixture.png","/api/attachments/fixture.png")',ctx);assert.equal(previews,1);
});
test("direct mobile subagent route binds request and discards stale UI results",async()=>{
 const html=readFileSync(new URL("../mobile/android/app/src/main/assets/index.html",import.meta.url),"utf8");
 const fn=html.slice(html.indexOf("async function sendAgentMessage(agentId,prompt)"),html.indexOf("async function refreshStatus",html.indexOf("async function sendAgentMessage(agentId,prompt)")));
 // Slice only the function; it is followed by another top-level declaration.
 const exact=fn.slice(0,fn.indexOf("\n}",1)+2);
 const assigned="2026-12-27T00:00:00Z",state={current:"s1",connectionEpoch:1,session:{id:"s1",projectId:"p1",projectAssignedAt:assigned,liveActive:true},sessions:[],agentSending:new Set()};
 const requests=[];let releases=[],painted=0;
 const ctx=vm.createContext({state,renderAgentDetail:()=>{},upsertAgent:()=>painted++,setAgents:()=>painted++,
  api:async(path,opt)=>{requests.push({path,body:JSON.parse(opt.body)});return {json:()=>new Promise(resolve=>releases.push(resolve))}}});
 vm.runInContext(exact,ctx);
 const pending=vm.runInContext('sendAgentMessage("a","hello")',ctx);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(releases.length,1);
 assert.equal(requests[0].path,"/api/sessions/s1/agents/a/messages");
 assert.deepEqual(requests[0].body,{prompt:"hello",sessionId:"s1",projectId:"p1",expectedProjectAssignedAt:assigned});
 state.current="s2";state.session={id:"s2",projectId:"p2",projectAssignedAt:assigned};
 releases.shift()({agent:{id:"a"}});await pending;assert.equal(painted,0);
 const source=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
 const handler=source.slice(source.indexOf("async function pushAgentFollowUp("),source.indexOf("const readBody ="));
 const session={id:"s1",projectId:"p1",projectAssignedAt:assigned,agents:{a:{id:"a"}}};
 const active=new Map([["s1",{provider:"anthropic",pendingInputs:[]}]]);
 let events=0,writes=0;
 const {ProjectError}=await import("../projects.mjs");
 const stubs={active,sessions:{s1:session},SESSIONS:"fixture",mergeSessions:a=>a,loadJson:async()=>({}),
   matchesExpectedProjectMembership,ProjectError,addSessionAgentEvent:()=>events++,saveJson:async()=>writes++};
 const call=new Function(...Object.keys(stubs),handler+"\nreturn pushAgentFollowUp;")(...Object.values(stubs));
 const ref={sessionId:"s1",projectId:"p1",expectedProjectAssignedAt:assigned};
 for(const invalid of [{...ref,sessionId:"s2"},{...ref,projectId:"p2"},{...ref,expectedProjectAssignedAt:null}]){
  await assert.rejects(call("s1","a","stale",invalid),e=>e.status===409);
 }
 assert.equal(events,0);assert.equal(writes,0);assert.equal(active.get("s1").pendingInputs.length,0);
 await call("s1","a","yes",ref);assert.equal(events,1);assert.equal(writes,1);
 assert.equal(active.get("s1").pendingInputs.length,1);
 await call("s1","a","legacy");assert.equal(events,2);assert.equal(writes,2);
});
