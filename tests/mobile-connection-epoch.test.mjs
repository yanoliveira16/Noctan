import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
const html=readFileSync(new URL("../mobile/android/app/src/main/assets/index.html",import.meta.url),"utf8").replace(/\r\n/g,"\n");
const extract=(start,end)=>html.slice(html.indexOf(start),html.indexOf(end,html.indexOf(start)));
const guards=()=>html.includes("function connectionCurrent")?extract("function connectionCurrent","let voiceScope=null"):"function connectionCurrent(epoch){return epoch===state.connectionEpoch} function assertConnection(epoch){if(!connectionCurrent(epoch))throw Error('stale')}";
const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j});return {promise,resolve,reject}};
const wait=()=>new Promise(resolve=>setImmediate(resolve));
const stale=e=>e.staleConnection===true;
function mount(code,env){const ctx=vm.createContext(env);vm.runInContext(guards()+code,ctx);return ctx;}
test("summary headers from A and delayed body after switch must not replace B's list",async()=>{
 const gate=deferred(),state={connectionEpoch:0,sessions:[{id:"A"}]},fixtureB=[{id:"B",projectId:"pB"}];let render=0;
 const ctx=mount(extract("async function refreshSessionSummaries","async function loadSessions"),{state,api:async()=>({json:()=>gate.promise}),renderSessions:()=>render++});
 const pending=vm.runInContext("refreshSessionSummaries()",ctx);
 await wait();state.connectionEpoch++;state.sessions=fixtureB;
 gate.resolve([{id:"A",projectId:"pA",title:"old-fixture"}]);
 await assert.rejects(pending,stale);assert.strictEqual(state.sessions,fixtureB);assert.equal(render,0);
});
test("normal same-epoch summary still renders and failed request preserves current list",async()=>{
 const state={connectionEpoch:7,sessions:[]},rows=[{id:"B"}];let renders=0,fail=false;
 const ctx=mount(extract("async function refreshSessionSummaries","async function loadSessions"),{state,api:async()=>({json:async()=>{if(fail)throw Error("bad body");return rows;}}),renderSessions:()=>renders++});
 await vm.runInContext("refreshSessionSummaries()",ctx);assert.strictEqual(state.sessions,rows);assert.equal(renders,1);
 fail=true;await assert.rejects(vm.runInContext("refreshSessionSummaries()",ctx),/bad body/);assert.strictEqual(state.sessions,rows);assert.equal(renders,1);
});
test("status body from A cannot overwrite B's model or label on success/failure",async()=>{
 for(const fail of [false,true]){
  const gate=deferred(),oldConfig={provider:"openai",openaiModel:"old-model"},newConfig={provider:"anthropic",model:"new-model"};
  const state={connectionEpoch:1,config:oldConfig};let paints=0;
  const ctx=mount(extract("async function refreshStatus","async function saveConfig"),{state,api:async()=>({json:()=>gate.promise}),$:()=>{paints++;return {}},setStatus:()=>paints++,syncProviderModels:()=>{},modelName:String,effortName:String});
  const pending=vm.runInContext("refreshStatus()",ctx);await wait();state.connectionEpoch++;state.config=newConfig;
  if(fail)gate.reject(Error("old fixture failure"));else gate.resolve({config:oldConfig});
  await assert.rejects(pending);assert.strictEqual(state.config,newConfig);assert.equal(paints,0);
 }
});
test("loadSessions cannot open an old chain after awaiting summary from another connection",async()=>{
 const gate=deferred(),state={connectionEpoch:1,loading:false,streaming:false,current:"B",sessions:[{id:"B"}],explicitNew:false};let opens=0;
 const ctx=mount(extract("async function loadSessions","function modelName"),{state,refreshSessionSummaries:()=>gate.promise,openSession:()=>opens++,renderSession:()=>opens++});
 const pending=vm.runInContext("loadSessions(true)",ctx);await wait();state.connectionEpoch++;gate.resolve();
 await assert.rejects(pending,stale);assert.equal(opens,0);assert.equal(state.current,"B");
});
test("error response body from old PC is not exposed after headers or fetch failure",async()=>{
 for(const stage of ["body","network"]){
  const gate=deferred(),state={connectionEpoch:1,base:"http://a.invalid",token:"fixture"};
  const ctx=mount(extract("async function api(","const replyTools"),{state,authHeaders:x=>x,fetch:stage==="body"?async()=>({ok:false,status:403,json:()=>gate.promise}):()=>gate.promise});
  const pending=vm.runInContext('api("/api/status")',ctx);await wait();state.connectionEpoch++;
  if(stage==="body")gate.resolve({error:"old-private-fixture"});else gate.reject(Error("old-network-fixture"));
  await assert.rejects(pending,stale);
 }
});
test("attachment conversion from A or a different thread cannot fill B or replace its draft",async()=>{
 for(const switchPc of [true,false]){
  const gate=deferred(),state={connectionEpoch:1,pending:[]};let key="A",renders=0;
  const ctx=mount(extract("async function addFiles","function renderPending"),{state,draftKey:()=>key,fileToDataUrl:()=>gate.promise,addMsg:()=>{},renderPending:()=>renders++});
  const pending=vm.runInContext('addFiles([{size:123,name:"fixture.txt"}])',ctx);await wait();
  if(switchPc)state.connectionEpoch++;else key="B";
  const fixture=[{name:"new draft"}];state.pending=fixture;gate.resolve({name:"old fixture"});await pending;
  assert.strictEqual(state.pending,fixture);assert.equal(state.pending.length,1);assert.equal(renders,0);
 }
});
test("old stream pending after done/connection change cancels without clearing B's active run",async()=>{
 const gate=deferred(),state={connectionEpoch:1,streaming:true,current:"A",assistant:null};let cancels=0,events=0,loads=0,hides=0;
 let reads=0;const reader={read:()=>reads++===0?gate.promise:Promise.resolve({done:true}),cancel:async()=>cancels++};
 const ctx=mount(extract("async function streamRun","async function sendFollowUp"),{state,fetch:async()=>({ok:true,body:{getReader:()=>reader}}),authHeaders:x=>x,TextDecoder,parsePacket:()=>events++,progress:()=>{},loadSessions:async()=>loads++,$:()=>({classList:{add:()=>hides++}})});
 const pending=vm.runInContext('streamRun({})',ctx);await wait();
 state.connectionEpoch++;state.current="B";state.streaming=true;state.assistant={fixture:"B"};
 gate.resolve({done:false,value:new TextEncoder().encode("event: done\n\n")});
 await assert.rejects(pending,stale);assert.equal(cancels,1);assert.equal(events,0);assert.equal(loads,0);assert.equal(hides,0);
 assert.equal(state.streaming,true);assert.equal(state.assistant.fixture,"B");
});
test("fallback discovery cannot revert a newer explicit user connection",async()=>{
 const gate=deferred(),state={connectionEpoch:1,base:"http://a.invalid",token:"A"};
 const ctx=mount(extract("async function tryDefaultConnection","// Guarda o pareamento"),{state,DEFAULT_BASE:"http://fallback.invalid",DEFAULT_TOKEN:"F",resetConnection:(base,token)=>{state.base=base;state.token=token;state.connectionEpoch++},refreshStatus:()=>gate.promise,rememberConnection:()=>{},localStorage:{setItem:()=>{}}});
 const pending=vm.runInContext("tryDefaultConnection()",ctx);await wait();assert.equal(state.base,"http://fallback.invalid");
 state.base="http://b.invalid";state.token="B";state.connectionEpoch++;
 gate.reject(Error("old fallback failed"));await assert.rejects(pending);assert.equal(state.base,"http://b.invalid");assert.equal(state.token,"B");
});

test("project coordinator response and stale editor from PC A cannot open or mutate same IDs on PC B",async()=>{
 const projectSource=readFileSync(new URL("../mobile/android/app/src/main/assets/mobile-projects.js",import.meta.url),"utf8");
 const ctx=vm.createContext({setTimeout,Date,confirm:()=>true});vm.runInContext(projectSource,ctx);
 class El{constructor(){this.children=[];this.textContent="";this.hidden=false;this.value="";this.open=false;}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=x}setAttribute(){}get lastChild(){return this.children.at(-1)}showModal(){this.open=true}close(){this.open=false}}
 const nodes=new Map(),doc={createElement:()=>new El(),getElementById:id=>{if(!nodes.has(id))nodes.set(id,new El());return nodes.get(id)}};
 const root=doc.getElementById("mobileProjectContent"),tree=(el,label)=>el.textContent===label?el:el.children.map(x=>tree(x,label)).find(Boolean);
 const gate=deferred(),calls=[];let pc="A",opens=0,refreshes=0;
 const view=ctx.NoctanMobileProjects.createProjects({doc,isBusy:()=>false,openThread:async()=>opens++,refreshSessions:async()=>refreshes++,closeSidebar:()=>{},newThread:()=>{},sessionSummary:()=>[],downloadArtifact:()=>{},openPr:()=>{},
  api:async(path,opt)=>{calls.push({pc,path,method:opt.method});const p={id:"same",name:"Project "+pc,workspaceConnected:true};if(path.endsWith("/coordinator"))return {json:()=>gate.promise};return {json:async()=>path==="/api/projects"?[p]:path.endsWith("/board")?{projectId:"same",coordinatorId:"project-coordinator-same",threads:[],artifacts:[],pullRequests:[]}:p};}});
 await view.showDirectory();await view.showProject("same");tree(root,"Editar").onclick();const submitA=doc.getElementById("mobileProjectEditorForm").onsubmit;
 const pending=tree(root,"Abrir coordenador").onclick();await wait();
 view.reset();pc="B";await view.showDirectory();await view.showProject("same");
 gate.resolve({projectId:"same",sessionId:"project-coordinator-same"});await pending;
 assert.equal(opens,0);assert.equal(refreshes,0);assert.equal(view.isOpen(),true);assert.equal(doc.getElementById("mobileProjectEditor").open,false);
 await submitA({preventDefault(){}});assert.equal(calls.filter(c=>c.pc==="B"&&c.method==="PATCH").length,0);
 assert.equal(view.getList()[0].name,"Project B");
});

test("boot and resume persist the successful connection in order, but stale discovery never opens the new PC",async()=>{
 for(const method of ["boot","resyncAfterResume"]){
  for(const switchPc of [false,true]){
   const gate=deferred(),state={connectionEpoch:1,streaming:false,sending:false,assistant:null};const calls=[];
   const code=method==="boot"?extract("async function boot","async function resyncAfterResume"):extract("async function resyncAfterResume","let pullStart=");
   const ctx=mount(code,{state,refreshStatus:async()=>{calls.push("status");await gate.promise;},rememberConnection:()=>calls.push("remember"),
    projects:{refreshList:async()=>calls.push("projects")},loadSessions:async keep=>calls.push("load:"+keep),
    tryDefaultConnection:async()=>{calls.push("fallback");return {connected:false,epoch:state.connectionEpoch}},setStatus:()=>{},$:()=>({})});
   const pending=vm.runInContext(method+"()",ctx);await wait();if(switchPc)state.connectionEpoch++;gate.resolve();await pending;
   assert.deepEqual(calls,switchPc?["status"]:["status","remember","projects","load:"+(method==="resyncAfterResume")]);
  }
 }
});

test("new PC can poll immediately even while old status is unresolved, old finally cannot unlock B's poll",async()=>{
 assert(html.includes("async function pollMobile"),"new connection-aware polling entrypoint missing");
 const gates=[deferred(),deferred()],state={connectionEpoch:1,current:null,streaming:false,loading:false,sending:false};let requests=0,lists=0,paints=0;
 const code=extract("let mobileRefresh=0","},1000);").replace("setInterval(async function","async function")+"}";
 const ctx=mount(code,{state,Date,refreshStatus:()=>gates[requests++].promise,projects:{refreshList:async()=>lists++,isOpen:()=>false},contextLabel:()=>paints++,setStatus:()=>{}});
 const a=vm.runInContext("pollMobile()",ctx);await wait();state.connectionEpoch++;const b=vm.runInContext("pollMobile()",ctx);await wait();
 assert.equal(requests,2);gates[0].resolve();await a;await vm.runInContext("pollMobile()",ctx);assert.equal(requests,2);
 gates[1].resolve();await b;assert.equal(lists,1);assert.equal(paints,1);
});

