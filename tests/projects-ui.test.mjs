
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createProjectsView, groupProjectSessions, draftKeyForProject, projectRunFields, projectIdFromSession, projectCoordinatorId } from "../public/projects.js";

const projects = [
  {id:"pg",name:"Primal Gods",description:"Mapas e campanha",workspace:"C:\\PrimalGods",repo:"yan/primal-gods",workspaceConnected:true,effectiveWorkspaceConnected:true,shareThreadContext:true},
  {id:"pi",name:"Pirates",description:"Frotas",effectiveWorkspace:"C:\\main",effectiveWorkspaceConnected:true,shareThreadContext:false},
  {id:"mh",name:"Machine Hunters",archived:true,workspace:"C:\\Machine"},
];
const initialSessions = [
  {id:"a",title:"Otimizar Ultra",projectId:"pg",updatedAt:"2026-12-27T00:01:00Z"},
  {id:"b",title:"Mapa naval",projectId:"pi",updatedAt:"2026-12-27T00:02:00Z"},
  {id:"c",title:"Avulsa antiga",updatedAt:"2026-12-27T00:03:00Z"},
  {id:"d",title:"Histórico arquivado",projectId:"mh",updatedAt:"2026-12-27T00:04:00Z"},
  {id:"busy",title:"Rodando",projectId:"pg",liveActive:true,updatedAt:"2026-12-27T00:05:00Z"},
];
function fixture({list=projects, ss=initialSessions, confirm=true, customRequest}={}) {
  class El {
    constructor(tag,id) { this.tag=tag; this.id=id; this._text=""; this.children=[]; this.attributes={}; this.hidden = false; this.disabled=false; this.value=""; this.checked=false; this.className="";
      this.classList={toggle:(name,on)=>{let set=new Set(this.className.split(" ").filter(Boolean));if(on===undefined)on=!set.has(name);on?set.add(name):set.delete(name);this.className=[...set].join(" ");return on;},add:name=>this.classList.toggle(name,true),remove:name=>this.classList.toggle(name,false)};
    }
    set textContent(v){this._text=String(v);this.children=[];} get textContent(){return this._text+this.children.map(c=>c.textContent).join(" ");}
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this.children=children;this._text="";}
    setAttribute(k,v){this.attributes[k]=String(v);}
    removeAttribute(k){delete this.attributes[k];}
    focus(){doc.activeElement=this;}
    style={values:{},setProperty:(k,v)=>{this.style.values[k]=v;}};
    getBoundingClientRect(){return this.id==="shellSidebar"?{left:0,right:280,width:280}:this.id==="projectBoard"?{left:900,right:1440,width:540}:this.tag==="main"?{left:280,right:1440,width:1160}:{left:0,right:1440,width:1440};}
    querySelector(tag){for(const c of this.children){if(c.tag===tag)return c;const match=c.querySelector?.(tag);if(match)return match;}return null;}
  }
  const elements=new Map(),listeners=new Map(),main=new El("main");main.parentElement=new El("div","layout");
  const doc={createElement:tag=>new El(tag),querySelector:()=>main,getElementById:id=>{if(!elements.has(id)){const el=new El("div",id);if(["projectMoveModal","projectEditor","projectsPage"].includes(id))el.hidden=true;elements.set(id,el);}return elements.get(id);},addEventListener:(k,v)=>listeners.set(k,v)};
  const calls=[],opened=[],started=[],deleted=[],assigned=[],confirmations=[];
  let items=list.map(x=>({...x})), sessions=ss.map(x=>({...x})), current=null, pid=null;
  const $=id=>doc.getElementById(id);
  const request=async(url,opts={})=>{
    const method=opts.method||"GET",body=opts.body?JSON.parse(opts.body):undefined;
    calls.push({url,method,body});
    if(customRequest){const result=await customRequest(url,method,body);if(result!==undefined)return result;}
    if(url==="/api/projects"&&method==="GET") return items;
    if(url==="/api/projects"&&method==="POST"){const item={id:"new-project",...body};items.push(item);return item;}
    if(url.endsWith("/coordinator")&&method==="POST"){
      const id=decodeURIComponent(url.split("/")[3]),cid=projectCoordinatorId(id);
      if(!sessions.some(s=>s.id===cid))sessions.push({id:cid,projectId:id,projectRole:"coordinator",title:"Coordenador"});
      return {sessionId:cid,projectId:id};
    }
    if(url.endsWith("/board")&&method==="GET"){
      const id=decodeURIComponent(url.split("/")[3]),coord=sessions.find(s=>s.id===projectCoordinatorId(id));
      return {projectId:id,coordinatorId:coord?.id||null,threads:sessions.filter(x=>x.projectId===id).map(x=>({...x,role:x.projectRole||"thread",status:"idle"})),artifacts:[],pullRequests:[]};
    }
    if(url.startsWith("/api/projects/")){const id=decodeURIComponent(url.split("/").at(-1));const p=items.find(p=>p.id===id);if(!p)throw Error("Projeto não encontrado");if(method==="PATCH")Object.assign(p,body);return p;}
    if(url.endsWith("/project")){const id=decodeURIComponent(url.split("/")[3]);const s=sessions.find(s=>s.id===id);if(!s||s.liveActive)throw Error("Conversa ativa");s.projectId=body.projectId;return {ok:true,sessionId:id,projectId:s.projectId};}
    throw Error("unexpected "+method+" "+url);
  };
  const view=createProjectsView({doc,request,sessions:()=>sessions,currentSession:()=>current,currentProjectId:()=>pid,globalWorkspace:()=>"C:\\geral",openSession:id=>{opened.push(id);current=id;pid=projectIdFromSession(sessions.find(s=>s.id===id));view.render();},startSession:id=>{started.push(id);pid=id;current=null;},deleteSession:(id,title)=>deleted.push([id,title]),isBusy:()=>false,assigned:async(id,projectId)=>{assigned.push([id,projectId]);sessions.find(s=>s.id===id).projectId=projectId;if(current===id)pid=projectId;},confirmAction:msg=>{confirmations.push(msg);return confirm;}});
  function find(el,pred){ if(pred(el)) return el; for(const c of el.children){const f=find(c,pred);if(f)return f;} }
  return {view,$,calls,opened,started,deleted,assigned,confirmations,main,doc,listeners,find,select:(id,projectId)=>{current=id;pid=projectId;view.render();}};
}
test("agrupa sessões antigas e indisponíveis sem reassociação automática",()=>{
  const groups=groupProjectSessions(projects,[...initialSessions,{id:"x",title:"Outro histórico",projectId:"unknown"}]);
  assert.deepEqual(groups.find(g=>g.project===null).sessions.map(s=>s.id),["c"]);
  assert.deepEqual(groups.find(g=>g.project?.id==="pg").sessions.map(s=>s.id),["busy","a"]);
  assert.equal(groups.find(g=>g.project?.id==="unknown").project.unavailable,true);
  assert.equal(groups.at(-1).project.archived,true);
  assert.equal(groupProjectSessions(projects,initialSessions,"Pirates").find(g=>g.project?.id==="pi").sessions.length,1);
  assert.equal(groupProjectSessions(projects,initialSessions,"Pirates").find(g=>g.project?.id==="pg").sessions.length,0);
});
test("página, cards, projeto selecionado, controle de pasta e nova thread",async()=>{
  const f=fixture();await f.view.openDirectory();
  assert.equal(f.main.classList.toggle("projectsOpen",true),true);
  const page=f.$("projectContent");
  assert.match(page.textContent,/Primal Gods/);assert.match(page.textContent,/Pirates/);assert.match(page.textContent,/Machine Hunters/);assert.match(page.textContent,/Sem projeto/);
  await f.view.openProject("pg");
  assert.match(page.textContent,/Otimizar Ultra/);assert.doesNotMatch(page.textContent,/Mapa naval/);
  assert.match(page.textContent,/Pasta própria conectada/);assert.match(page.textContent,/yan\/primal-gods/);assert.match(page.textContent,/6.500 caracteres/);
  await f.find(page,x=>x.tag==="button"&&x.textContent==="Abrir coordenador").onclick();
  assert.deepEqual(f.opened,[projectCoordinatorId("pg")]);assert.deepEqual(f.started,[]);assert.equal(f.$("projectsPage").hidden,true);
  f.select(null,"pg");assert.equal(f.$("threadProjectBadge").textContent,"Primal Gods");
  assert.match(f.$("workspaceLabel").textContent,/C:\\PrimalGods/);
  await f.view.openProject("pi");assert.match(page.textContent,/encaminhamento automático/);assert.match(page.textContent,/PASTA HERDADA/);
  assert.ok(f.find(page,x=>x.tag==="button"&&x.textContent==="Conectar pasta"));
  f.find(page,x=>x.className.includes("projectThreadOpen")).onclick();
  assert.deepEqual(f.opened,[projectCoordinatorId("pg"),"b"]);
  await f.view.openProject(null);assert.match(page.textContent,/Avulsa antiga/);assert.doesNotMatch(page.textContent,/Otimizar Ultra/);
});
test("criar/editar projeto envia só os campos explícitos; arquivo conserva histórico",async()=>{
  const f=fixture();await f.view.openDirectory();
  f.view.showEditor();
  assert.equal(f.$("projectField_shareThreadContext").checked,true);
  f.view.showEditor(f.view.find("pi"));assert.equal(f.$("projectField_shareThreadContext").checked,false);
  f.view.showEditor();assert.equal(f.$("projectField_shareThreadContext").checked,true);
  f.$("projectField_name").value="Novo";
  f.$("projectField_workspace").value="C:\\Novo";
  f.$("projectField_repo").value="yan/novo";
  f.$("projectField_instructions").value="Regras";
  f.$("projectField_context").value="Decisões";
  f.$("projectField_shareThreadContext").checked=true;
  await f.$("projectEditorForm").onsubmit({preventDefault(){}});
  assert.equal(f.$("projectEditor").hidden,true);
  assert.deepEqual(f.calls.find(c=>c.method==="POST"&&c.url==="/api/projects").body,{name:"Novo",description:"",workspace:"C:\\Novo",repo:"yan/novo",instructions:"Regras",context:"Decisões",shareThreadContext:true});
  assert.match(f.$("projectContent").textContent,/Novo/);
  f.view.showEditor(f.view.find("new-project"));f.$("projectField_description").value="Descrição revisada";
  await f.$("projectEditorForm").onsubmit({preventDefault(){}});
  assert.equal(f.calls.find(c=>c.method==="PATCH"&&c.url.endsWith("new-project")).body.description,"Descrição revisada");
  await f.find(f.$("projectContent"),e=>e.tag==="button"&&e.textContent==="Arquivar projeto").onclick();
  assert.equal(f.view.find("new-project").archived,true);
  assert.ok(f.calls.some(c=>c.method==="PATCH"&&c.body.archived===true));
  assert.equal(f.calls.some(c=>c.method==="DELETE"),false);
});
test("mover chat exige confirmação, autoritativo e sem execução ativa",async()=>{
  const f=fixture();await f.view.openDirectory();f.select("a","pg");
  f.view.showMove("busy");assert.equal(f.$("projectMoveModal").hidden,true);
  f.view.showMove("a");assert.equal(f.$("projectMoveTarget").value,"pg");
  f.$("projectMoveTarget").value="pi";
  await f.$("projectMoveForm").onsubmit({preventDefault(){}});
  assert.equal(f.confirmations.length,1);assert.match(f.confirmations[0],/histórico visível/);
  assert.deepEqual(f.assigned,[["a","pi"]]);assert.equal(f.$("threadProjectBadge").textContent,"Pirates");
  assert.equal(f.$("projectMoveModal").hidden,true);
  f.view.showMove("a");f.$("projectMoveTarget").value="";
  await f.$("projectMoveForm").onsubmit({preventDefault(){}});
  assert.deepEqual(f.assigned,[["a","pi"],["a",null]]);
  const declined=fixture({confirm:false});await declined.view.openDirectory();
  declined.view.showMove("a");declined.$("projectMoveTarget").value="pi";
  await declined.$("projectMoveForm").onsubmit({preventDefault(){}});
  assert.equal(declined.calls.some(c=>c.url.endsWith("/project")),false);
});
test("erro do servidor, arquivado, projeto ausente e sem chave não trocam destino",async()=>{
  const f=fixture({customRequest:(url,method)=>method==="POST"&&url.endsWith("/project")?Promise.reject(Error("Conversa ativa")):undefined});
  await f.view.openDirectory();
  f.view.showMove("a");f.$("projectMoveTarget").value="mh";await f.$("projectMoveForm").onsubmit({preventDefault(){}});
  assert.match(f.$("projectMoveError").textContent,/projeto ativo/);
  f.$("projectMoveTarget").value="pi";await f.$("projectMoveForm").onsubmit({preventDefault(){}});
  assert.equal(f.assigned.length,0);assert.match(f.$("projectMoveError").textContent,/Conversa ativa/);
  f.view.newThread("missing");f.view.newThread("mh");assert.equal(f.started.length,0);
  f.select("a","missing");assert.match(f.$("workspaceLabel").textContent,/não confirmado/);
  const broken=fixture({customRequest:url=>url==="/api/projects"?Promise.reject(Error("offline")):undefined});
  await broken.view.openDirectory();assert.match(broken.$("projectContent").textContent,/conversas continuam/);
  assert.doesNotMatch(broken.$("sessions").textContent,/Avulsa antiga/);
  broken.find(broken.$("sessions"),e=>e.className==="projectGroupToggle").onclick();
  assert.match(broken.$("sessions").textContent,/Avulsa antiga/);
});
test("origem de dados textual, sem HTML e sem interpolar ID no código",async()=>{
  const f=fixture({list:[{id:"html",name:"<img onerror=bad>",description:"<script>bad()</script>",workspace:"C:\\x"}],ss:[{id:"s",title:"<svg>",projectId:"html"}]});
  await f.view.openDirectory();
  assert.match(f.$("projectContent").textContent,/<img onerror=bad>/);
  await f.view.openProject("html");assert.match(f.$("projectContent").textContent,/<svg>/);
  assert.equal(f.$("projectContent").innerHTML,undefined);
});
test("rascunhos vinculados e payload nunca reatribuem sessões existentes",()=>{
  assert.equal(draftKeyForProject(null),"new");
  assert.notEqual(draftKeyForProject("pg"),draftKeyForProject("pi"));
  assert.deepEqual(projectRunFields("s","pi"),{});
  assert.deepEqual(projectRunFields(null,"pg"),{projectId:"pg"});
  assert.deepEqual(projectRunFields(null,null),{projectId:null});
});
test("painel do coordenador usa estado real do projeto e só dispara lote após confirmação",async()=>{
 const model={provider:"openai",model:"gpt-test",effort:"low"};
 const board={projectId:"pg",coordinatorId:projectCoordinatorId("pg"),threads:[{id:projectCoordinatorId("pg"),title:"Coordenador",role:"coordinator",status:"idle"},{id:"w1",role:"worker",title:"Rede",status:"waiting",queued:true,pendingPrompt:"Testar rede"},{id:"w2",role:"worker",title:"UI",status:"running",active:true},{id:"w3",role:"worker",title:"Auditoria",status:"completed",runStatus:"completed"}],pullRequests:[{number:"42",url:"https://github.com/yan/primal-gods/pull/42",sessionId:"w2",state:"OPEN",checkedAt:"2026-12-28T00:00:00Z"},{number:"43",url:"https://github.com/yan/primal-gods/pull/43",sessionId:"w2",state:"MERGED"},{number:"99",url:"https://example.invalid/pull/99",sessionId:"w1"}],artifacts:[{name:"proof.png",url:"/api/attachments/proof.png",sessionId:"w1"},{name:"bad.png",url:"https://example.invalid/bad.png"}],model,limit:{blocked:0,resetAt:null}};
 const f=fixture({ss:[...initialSessions,{id:projectCoordinatorId("pg"),projectId:"pg",title:"Coordenador",projectRole:"coordinator"}],customRequest:(url,method,body)=>{
   if(url.endsWith("/board"))return board;
   if(url.endsWith("/dispatch"))return {accepted:body.ids,projectId:"pg",model};
   if(url.endsWith("/coordinator"))return {projectId:"pg",sessionId:projectCoordinatorId("pg")};
 }});
 await f.view.refresh();f.select(projectCoordinatorId("pg"),"pg");await new Promise(r=>setImmediate(r));
 assert.equal(f.$("projectBoard").hidden,false);
 assert.match(f.$("projectBoardContent").textContent,/Aguardando você.*Rede.*Testar rede/);
 assert.match(f.$("projectBoardContent").textContent,/Trabalhando.*UI.*#42/);
 assert.match(f.$("projectBoardContent").textContent,/Aguardando você.*Rede.*proof.png/);
 assert.doesNotMatch(f.$("projectBoardContent").textContent,/#99|bad.png/);
 assert.equal(f.$("projectBoardThreadCount").textContent,"3");
 assert.ok(f.find(f.$("projectBoardContent"),e=>e.className==="boardPrLink open"&&e.textContent.includes("#42")));
 assert.ok(f.find(f.$("projectBoardContent"),e=>e.className==="boardPrLink unknown"&&e.textContent.includes("#43")));
 assert.ok(f.find(f.$("projectBoardContent"),e=>e.className==="boardStatus running live"));
 const resolved=f.find(f.$("projectBoardContent"),e=>e.className==="boardGroupHead"&&e.textContent.includes("Resolvidos"));assert.equal(resolved.attributes["aria-expanded"],"false");
 assert.equal(f.$("projectBoardLimit").hidden,true);assert.equal(f.$("projectBoardLimit").textContent,"");
 board.limit.blocked=1;board.threads.find(t=>t.id==="w1").billingBlocked=true;f.view.render();
 assert.equal(f.$("projectBoardLimit").hidden,true);assert.match(f.$("projectBoardContent").textContent,/Limite do provedor.*Rede.*Limite registrado/);
 board.limit.blocked=0;board.threads.find(t=>t.id==="w1").billingBlocked=false;f.view.render();assert.equal(f.$("projectBoardLimit").hidden,true);
 assert.match(f.main.className,/projectBoardNavOpen/);assert.equal(f.$("projectBoardNavToggle").hidden,true);
 f.$("shellSidebarClose").onclick();assert.match(f.main.className,/shellNavClosed/);assert.equal(f.$("projectBoardNavToggle").hidden,false);
 f.$("projectBoardNavToggle").onclick();assert.doesNotMatch(f.main.className,/shellNavClosed/);
 f.$("projectBoardExpand").onclick();assert.match(f.main.className,/projectBoardWide/);
 f.$("projectBoardExpand").onclick();assert.doesNotMatch(f.main.className,/projectBoardWide/);
 const content=f.$("projectBoardContent");
 const panelHead=()=>f.find(content,e=>e.className==="boardGroupHead"&&e.textContent.includes("Aguardando você"));
 const body=()=>f.find(content,e=>e.className==="boardGroupBody"&&e.textContent.includes("Rede"));
 assert.equal(panelHead().attributes["aria-expanded"],"true");panelHead().onclick();
 assert.equal(panelHead().attributes["aria-expanded"],"false");assert.equal(body().hidden,true);
 f.$("projectBoardSearch").value="Rede";f.$("projectBoardSearch").oninput();assert.equal(body().hidden,false);
 f.$("projectBoardSearch").value="";f.$("projectBoardSearch").oninput();assert.equal(body().hidden,true);
 panelHead().onclick();assert.equal(body().hidden,false);
 assert.equal(f.find(content,e=>e.className.split(" ").includes("boardCoordinator")),undefined);
 f.select("w2","pg");const pin=f.find(content,e=>e.className.split(" ").includes("boardCoordinator"));
 await pin.onclick();assert.equal(f.opened.at(-1),projectCoordinatorId("pg"));assert.equal(f.calls.filter(c=>c.url.endsWith("/coordinator")).length,0);
 f.$("projectLibraryBtn").onclick();assert.match(content.textContent,/Sua biblioteca.*proof.png/);f.$("projectBoardThreadsTab").onclick();
 f.$("projectBoardFilter").onclick();assert.equal(f.$("projectBoardFilter").attributes["aria-pressed"],"true");assert.doesNotMatch(content.textContent,/Resolvidos/);f.$("projectBoardFilter").onclick();
 assert.equal(f.calls.filter(c=>c.url.endsWith("/dispatch")).length,0);
 f.$("projectBoardResume").checked=true;
 await f.$("projectBoardLaunch").onclick();
 assert.deepEqual(f.calls.find(c=>c.url.endsWith("/dispatch")).body,{ids:["w1"],model,resumeOnRestart:true});
 assert.match(f.confirmations.at(-1),/Disparar 1 tarefa.*openai.*gpt-test/);
 f.$("projectBoardContextTab").onclick();
 assert.match(f.$("projectBoardContent").textContent,/PASTA PRÓPRIA/);
 assert.equal(f.$("projectBoardSearchRow").hidden,true);assert.equal(f.$("projectBoardActions").hidden,true);
 f.select(null,null);
 assert.equal(f.$("projectBoard").hidden,true);
 assert.equal(f.$("projectBoardNavToggle").hidden,true);assert.equal(f.$("projectFocusSettings").hidden,false);
});

const realApp = (await readFile(new URL("../public/app.js",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
function sourceSection(source, start, end){const a=source.indexOf(start),b=source.indexOf(end,a+1);assert.ok(a>=0&&b>a);return source.slice(a,b);}
test("funções reais saveDraft/restoreDraft isolam texto e anexo por projeto e sessão",()=>{
  const snippet=sourceSection(realApp,"const promptDrafts =", "function detachRun()");
  const storage=new Map(),prompt={value:""},state={attachments:[]};
  const draft=new Function("localStorage","state","$","renderAttachments",snippet+"\nreturn { saveDraft, restoreDraft };")({getItem:key=>storage.get(key),setItem:(key,val)=>storage.set(key,val)},state,()=>prompt,()=>{});
  draft.restoreDraft(draftKeyForProject("pg"));prompt.value="segredo do rascunho pg";state.attachments=[{name:"a.png"}];draft.saveDraft();
  draft.restoreDraft(draftKeyForProject("pi"));assert.equal(prompt.value,"");assert.deepEqual(state.attachments,[]);
  prompt.value="pi";state.attachments=[{name:"b.txt"}];draft.saveDraft();
  draft.restoreDraft(draftKeyForProject(null));assert.equal(prompt.value,"");assert.deepEqual(state.attachments,[]);
  draft.restoreDraft(draftKeyForProject("pg"));assert.equal(prompt.value,"segredo do rascunho pg");assert.equal(state.attachments[0].name,"a.png");
  draft.restoreDraft("session1");assert.deepEqual(state.attachments,[]);
  assert.doesNotMatch(storage.get("noctan.drafts"),/a.png|b.txt/);
});
test("entrada real send inclui projectId somente antes do primeiro turno; troca de tela cancela envio pendente",async()=>{
  const runSource=sourceSection(realApp,"async function send() {","\nfunction lines(id)");
  for(const [target,project,switched] of [[null,"pg",false],["s","pi",false],[null,null,false],[null,"pg",true]]){
    const els=new Map(),calls=[],state={current:target,currentProjectId:project,running:false,remoteRunning:false,loadingSession:false,resumeInterrupted:false,editReplayIndex:null,attachments:[],provider:"anthropic",liveRuns:new Map()};
    const $=id=>{if(!els.has(id))els.set(id,{value:id==="prompt"?"Teste":"",replaceChildren(){},textContent:""});return els.get(id);};
    const fakeFetch=async(url,opts)=>{
      calls.push([url,JSON.parse(opts.body)]);
      const packet="event: start\ndata: "+JSON.stringify({sessionId:target||"created"})+"\n\n";
      let done=false;return {ok:true,body:{getReader:()=>({read:async()=>done?{done:true}:(done=true,{done:false,value:new TextEncoder().encode(packet)})})}};
    };
    const stubs={
      state,$,projectRunFields,fetch:fakeFetch,request:async()=>({liveActive:false}),setRunning:x=>state.running=x,
      stopDictationForSend:()=>Promise.resolve(),resetPromptNavigation(){},saveDraft(){},renderAttachments(){},showReplyDraft(){},replyRequest:q=>q,
      message:()=>({remove(){}}),ensureLiveRunMeta:()=>null,beginProgress(){},updateProgress(){},pollLiveSnapshot(){},
      refresh:async()=>{},loadSession:async()=>{},endProgress(){},show(){},addProgressEvent(){},keepProgressLast(){},
    };
    const create=new Function(...Object.keys(stubs),"let viewEpoch=0,historySendVersion=0,sendingViews=new Map(),sentPrompts=[],assistantSegmentEpoch=0,progressStarted=0,draftKey='new',promptDrafts={},attachmentDrafts=new Map(),runAbort=null;\n"+runSource+"\nreturn {send, switchView:()=>viewEpoch++};");
    const actual=create(...Object.values(stubs));
    const pending=actual.send();if(switched)actual.switchView();await pending;
    if(switched){assert.equal(calls.length,0);continue;}
    assert.equal(calls.length,1);assert.equal(calls[0][0],"/api/run");
    if(target)assert.equal(Object.hasOwn(calls[0][1],"projectId"),false);else assert.equal(calls[0][1].projectId,project);
    assert.equal(calls[0][1].sessionId,target);
  }
});

test("entrada real HTML/JS/CSS tem IDs únicos e integração preservada em LF e CRLF",async()=>{
  const html=await readFile(new URL("../public/index.html",import.meta.url),"utf8");
  const module=await readFile(new URL("../public/projects.js",import.meta.url),"utf8");
  const style=await readFile(new URL("../public/style.css",import.meta.url),"utf8");
  const ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(x=>x[1]);
  assert.equal(ids.length,new Set(ids).size);
  for(const [_,id] of module.matchAll(/\$\("([^"]+)"\)/g)) assert.ok(ids.includes(id),"ID ausente: "+id);
  for(const key of ["name","description","workspace","repo","instructions","context","shareThreadContext"]) assert.ok(ids.includes("projectField_"+key));
  assert.match(style,/main\.projectsOpen\s*\{/);
  assert.match(style,/#projectBtn\s*\{/);
  for(const source of [realApp,realApp.replace(/\n/g,"\r\n")]) {
    const normalized=source.replace(/\r\n/g,"\n");
    const send=sourceSection(normalized,"async function send() {","\nfunction lines(id)");
    assert.ok(send.includes("...projectRunFields(targetSessionId, targetProjectId)"));
    assert.ok(normalized.includes("projectView.showChat();"));
    assert.ok(normalized.includes('class="biglogo"') || normalized.includes("draftKeyForProject"));
  }
  assert.match(html,/id="connectorsBtn"/); assert.match(html,/id="claudePicker"/); assert.match(html,/id="openaiCatalog"/);
});

test("loadSession real disables sending after failed load; retry adopts authoritative project and draft",async()=>{
  const loadSource=sourceSection(realApp,"async function loadSession(id)","function updateCost()");
  const sendSource=sourceSection(realApp,"async function send() {","\nfunction lines(id)");
  const state={current:"old",currentProjectId:"other",loadingSession:false,running:false,remoteRunning:false,attachments:[],sessions:[{id:"S",projectId:"stale"}],config:{}};
  const els=new Map(), restored=[],requests=[];
  const $=id=>{if(!els.has(id))els.set(id,{disabled:false,value:"draft",textContent:"",replaceChildren(){}});return els.get(id);};
  let reject=true;
  const request=async path=>{requests.push(path);if(reject)throw Error("offline");return {id:"S",projectId:"confirmed",messages:[],title:"Loaded",liveActive:false};};
  const stubs={state,$,projectIdFromSession,request,saveDraft(){},showReplyDraft(){},detachRun(){},endProgress(){},renderAttachments(){},setSessionAgents(){},show(){},updateSessions(){},setSlashCommands(){},updateProviderUI(){},setPromptHistory(){},restoreDraft:id=>restored.push(id),historyMessage(){},rememberHistory(){},updateCost(){},followRemoteSession(){throw Error("not live");}};
  const load=new Function(...Object.keys(stubs),"let viewEpoch=0,draftKey='old',remoteCardId=null;\n"+loadSource+"\nreturn loadSession;")(...Object.values(stubs));
  await assert.rejects(load("S"),/offline/);
  assert.equal(state.current,"S");assert.equal(state.loadingSession,true);assert.equal($("send").disabled,true);assert.equal($("prompt").disabled,true);
  const send=new Function("state",sendSource+"\nreturn send;")(state);
  await send();assert.deepEqual(requests,["/api/sessions/S"]);assert.deepEqual(restored,[]);
  reject=false;await load("S");
  assert.equal(state.current,"S");assert.equal(state.currentProjectId,"confirmed");
  assert.equal(state.loadingSession,false);assert.equal($("send").disabled,false);assert.equal($("prompt").disabled,false);
  assert.deepEqual(restored,["S"]);assert.deepEqual(requests,["/api/sessions/S","/api/sessions/S"]);
});

test("project custom appearance is scoped by project and falls back to the default glyph",async()=>{
 const f=fixture();await f.view.openDirectory();f.select("a","pg");
 assert.equal(f.$("threadProjectBadge").attributes["data-project-icon"],"◇");
 f.$("projectCustomizeBtn").onclick();
 f.$("projectField_icon").value="🎮";f.$("projectField_color").value="blue";
 await f.$("projectEditorForm").onsubmit({preventDefault(){}});
 assert.equal(f.$("threadProjectBadge").attributes["data-project-icon"],"🎮");
 f.select("b","pi");assert.equal(f.$("threadProjectBadge").attributes["data-project-icon"],"◇");
 assert.equal(f.view.find("pi").icon,undefined);
 f.select("a","pg");assert.equal(f.$("threadProjectBadge").attributes["data-project-icon"],"🎮");
 f.$("projectCustomizeBtn").onclick();f.$("projectField_icon").value="";f.$("projectField_color").value="";
 await f.$("projectEditorForm").onsubmit({preventDefault(){}});
 assert.equal(f.$("threadProjectBadge").attributes["data-project-icon"],"◇");
});

test("startup status+sessions array hydrates actual project view without writing saved history",async()=>{
 const f=fixture({list:[projects[0]],ss:[initialSessions[0],initialSessions[2]]});
 const src=(await readFile(new URL("../public/app.js",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
 const block=src.slice(src.indexOf("async function refresh() {"),src.indexOf("\nfunction agentStatusLabel"));
 const state={config:{},discovery:{},sessions:[],current:null};
 const status={config:{provider:"anthropic"},discovery:{providerKeys:{anthropic:true}},sessionCount:2};
 const calls=[];
 const scope={state,request:async path=>{calls.push(path);return path==="/api/status"?status:[initialSessions[0],initialSessions[2]];},$:f.$,
   projectView:f.view,micServerPreferenceInitialized:true,selectedMicId:"default",selectedMicLabel:"",localStorage:{setItem(){}},projectIdFromSession,
   promptHistoryIndex:0,sentPrompts:[],document:{querySelectorAll:()=>[]},effortLabel:x=>x,
   updateProviderUI(){},updateTunnelUI(){},updateSessions:()=>f.view.render(),updateCreditBalance(){},updateConnectState(){}};
 const refresh=new Function(...Object.keys(scope),block+"\nreturn refresh;")(...Object.values(scope));
 await refresh();assert.deepEqual(calls,["/api/status","/api/sessions"]);assert.equal(state.sessions.length,2);
 const sessions=f.$("sessions");assert.match(sessions.textContent,/Primal Gods/);assert.match(sessions.textContent,/Sem projeto/);
 assert.ok(f.calls.some(x=>x.method==="GET"&&x.url==="/api/projects"));
 assert.ok(f.calls.every(x=>x.method==="GET"));
});
test("actual sidebar and threads resizer handles change widths on pointer and keyboard, stop at bounds",async()=>{
 const f=fixture();await f.view.refresh();
 const nav=f.$("shellSidebarResize"),board=f.$("projectBoardResize"),layout=f.main.parentElement;
 nav.onpointerdown({button:0,pointerId:1,preventDefault(){}});f.listeners.get("pointermove")({clientX:350});
 assert.equal(layout.style.values["--shell-nav-width"],"350px");f.listeners.get("pointerup")();
 f.listeners.get("pointermove")({clientX:500});assert.equal(layout.style.values["--shell-nav-width"],"350px");
 nav.onkeydown({key:"ArrowLeft",preventDefault(){}});assert.equal(layout.style.values["--shell-nav-width"],"256px");
 board.onpointerdown({button:0,pointerId:2,preventDefault(){}});f.listeners.get("pointermove")({clientX:800});
 assert.equal(f.main.style.values["--project-board-width"],"640px");f.listeners.get("pointercancel")();
 board.onkeydown({key:"ArrowRight",preventDefault(){}});assert.equal(f.main.style.values["--project-board-width"],"516px");
});

test("eleven project threads stay in one right board; single project rows, default coordinator, clear drill-in and real scoped proposal",async()=>{
 const pg=projects[0],pi=projects[1],model={provider:"anthropic",model:"opus-test",effort:"medium"};
 const coordinator=id=>({id:projectCoordinatorId(id),projectId:id,projectRole:"coordinator",title:"Coordenador · "+id});
 const workers=Array.from({length:11},(_,i)=>({id:"w"+i,title:"Thread "+i,projectId:"pg",projectRole:i<8?"worker":undefined}));
 const general=Array.from({length:4},(_,i)=>({id:"g"+i,title:"Avulsa "+i,projectId:null}));
 const original=[coordinator("pg"),coordinator("pi"),...workers,...general];
 const snapshot=JSON.stringify(original);
 const wb=workers.map((w,i)=>({id:w.id,title:w.title,role:w.projectRole||"thread",status:"idle",updatedAt:"2026-12-29T01:30:00Z",...(i===0?{status:"running",active:true}:i===1?{status:"waiting",active:true,awaitingUser:true}:i===2?{status:"waiting",billingBlocked:true}:i===3?{status:"waiting",queued:true,pendingPrompt:"proposta existente"}:i===4?{runStatus:"failed"}:i===5?{status:"completed",runStatus:"completed"}:{})}));
 const boards={pg:{projectId:"pg",coordinatorId:projectCoordinatorId("pg"),threads:[{...coordinator("pg"),role:"coordinator",status:"idle"},...wb],limit:{blocked:1,resetAt:null},model,artifacts:[],pullRequests:[]},pi:{projectId:"pi",coordinatorId:projectCoordinatorId("pi"),threads:[{...coordinator("pi"),role:"coordinator",status:"idle"}],model,artifacts:[],pullRequests:[]}};
 const f=fixture({list:[pg,pi],ss:original,customRequest:(url,method,body)=>{
   const id=url.split("/")[3];
   if(url.endsWith("/board"))return boards[id];
   if(url.endsWith("/proposals")){
     assert.equal(id,"pg");assert.deepEqual(body,{tasks:[{title:"Nova tarefa",prompt:"Instruções específicas"}]});
     boards.pg.threads.push({id:"new-worker",role:"worker",title:"Nova tarefa",status:"waiting",queued:true,pendingPrompt:"Instruções específicas"});
     return {projectId:"pg",tasks:[{id:"new-worker"}]};
   }
   if(url.endsWith("/dispatch")){assert.equal(id,"pg");return {projectId:id,accepted:body.ids,model};}
 }});
 const findAll=(e,pred)=>[...(pred(e)?[e]:[]),...e.children.flatMap(c=>findAll(c,pred))];
 await f.view.refresh();
 const sidebar=f.$("sessions"),right=f.$("projectBoardContent");
 assert.equal(findAll(sidebar,e=>e.className.includes("projectHomeRow")).length,2);
 assert.doesNotMatch(sidebar.textContent,/Thread 0|Thread 10|Coordenador · pg|Avulsa 0/);
 const pgRow=()=>f.find(sidebar,e=>e.className==="projectGroupName"&&e.textContent.includes("Primal Gods"));
 const piRow=()=>f.find(sidebar,e=>e.className==="projectGroupName"&&e.textContent.includes("Pirates"));
 await pgRow().onclick();await pgRow().onclick();
 assert.deepEqual(f.opened,[projectCoordinatorId("pg")]);assert.equal(f.calls.filter(c=>c.url.endsWith("/coordinator")&&c.method==="POST").length,0);
 assert.equal(f.$("projectBoardThreadCount").textContent,"11");
 const rows=findAll(right,e=>e.className.split(" ").includes("boardThread"));
 assert.equal(rows.length,11);assert.equal(new Set(rows.map(r=>r.textContent.match(/Thread \d+/)?.[0])).size,11);
 assert.match(right.textContent,/Limite do provedor.*Thread 2.*reset não informado/);
 assert.equal(f.$("projectBoardLimit").hidden,true);
 for(const name of ["Sem atividade","Resolvidos"]){const h=f.find(right,e=>e.className==="boardGroupHead"&&e.textContent.includes(name));assert.equal(h.attributes["aria-expanded"],"false");}
 const worker=f.find(right,e=>e.className==="boardThreadLink"&&e.textContent.includes("Thread 0"));await worker.onclick();
 assert.equal(f.opened.at(-1),"w0");
 const back=f.find(right,e=>e.className==="boardCoordinator");assert.match(back.textContent,/Voltar ao coordenador/);
 await back.onclick();assert.equal(f.opened.at(-1),projectCoordinatorId("pg"));
 await piRow().onclick();assert.equal(f.opened.at(-1),projectCoordinatorId("pi"));assert.doesNotMatch(right.textContent,/Thread 0|Trabalhando|Sem atividade|Resolvidos|Limite do provedor/);
 await pgRow().onclick();assert.equal(f.$("projectBoardThreadCount").textContent,"11");
 await f.$("projectBoardAdd").onclick();assert.equal(f.$("projectTaskEditor").hidden,false);
 f.$("projectTaskTitle").value="Nova tarefa";f.$("projectTaskPrompt").value="Instruções específicas";
 await f.$("projectTaskEditor").onsubmit({preventDefault(){}});
 assert.equal(f.$("projectTaskEditor").hidden,true);assert.match(right.textContent,/Nova tarefa/);
 assert.equal(f.calls.filter(c=>c.url.endsWith("/dispatch")).length,0);
 await f.$("projectBoardLaunch").onclick();
 assert.equal(f.calls.filter(c=>c.url.endsWith("/dispatch")).length,1);assert.match(f.confirmations.at(-1),/Disparar.*Primal Gods/);
 assert.equal(f.calls.some(c=>["DELETE","PATCH"].includes(c.method)||c.url.endsWith("/project")),false);
 assert.equal(JSON.stringify(original),snapshot);
});
test("two project clicks with delayed coordinator create cannot steal newer project selection or create duplicate",async()=>{
 const piCoord={id:projectCoordinatorId("pi"),projectId:"pi",projectRole:"coordinator",title:"Coordenador"};
 let resolve;const gate=new Promise(r=>resolve=r);let creates=0;
 const f=fixture({list:[projects[0],projects[1]],ss:[piCoord],customRequest:(url,method)=>{
   if(url.endsWith("/pg/coordinator")&&method==="POST"){creates++;return gate;}
 }});
 await f.view.refresh();
 const row=name=>f.find(f.$("sessions"),e=>e.className==="projectGroupName"&&e.textContent.includes(name));
 const a=row("Primal Gods").onclick(),b=row("Primal Gods").onclick();
 assert.equal(creates,1);
 await row("Pirates").onclick();resolve({projectId:"pg",sessionId:projectCoordinatorId("pg")});
 await Promise.all([a,b]);
 assert.deepEqual(f.opened,[projectCoordinatorId("pi")]);
 assert.equal(f.calls.filter(c=>c.url.endsWith("/dispatch")).length,0);
});
test("permanent PC Controller footer exposes real connected, pending and disconnected states",async()=>{
 const src=(await readFile(new URL("../public/app.js",import.meta.url),"utf8")).replace(/\r\n/g,"\n");
 const block=src.slice(src.indexOf("function updateTunnelUI()"),src.indexOf("\nlet pcReconnectInProgress"));
 const el={attrs:{},className:"",title:"",classList:{toggle:(k,on)=>{el.connected=on;}},setAttribute(k,v){this.attrs[k]=v;}};
 const dot={className:""};
 const state={discovery:{pcController:{localMcpConfigured:true,localConnected:true,localState:"connected",runtimeKeyConfigured:false,status:"stopped"}}};
 const render=new Function("state","$","pcReconnectInProgress",block+"\nreturn updateTunnelUI;")(state,id=>id==="pcControllerBtn"?el:dot,false);
 render();assert.equal(dot.className,"connected");assert.equal(el.connected,true);assert.match(el.attrs["aria-label"],/conectado$/);
 state.discovery.pcController.localConnected=false;state.discovery.pcController.localState="connecting";render();assert.equal(dot.className,"connecting");
 state.discovery.pcController.localState="error";render();assert.equal(dot.className,"error");assert.match(el.attrs["aria-label"],/desconectado/);assert.equal(el.connected,false);
 const html=await readFile(new URL("../public/index.html",import.meta.url),"utf8");
 assert.equal((html.match(/id="pcControllerBtn"/g)||[]).length,1);
 assert.match(html,/class="pcControllerFooter"><button id="pcControllerBtn"/);
});
