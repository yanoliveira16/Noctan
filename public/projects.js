import { mountProjectImport } from "./project-import.js";

export const UNASSIGNED = null;
export function draftKeyForProject(id) {
  return id ? "new:project:" + id : "new";
}
export function projectRunFields(sessionId, projectId) {
  // Existing sessions are authoritative on the server. Never move one by sending a new projectId.
  return sessionId ? {} : { projectId: projectId || null };
}
export function projectIdFromSession(session) {
  return typeof session?.projectId === "string" && session.projectId ? session.projectId : null;
}
export function groupProjectSessions(projects, sessions, term = "") {
  const groups = new Map(projects.map(project => [project.id, { project, sessions: [] }]));
  groups.set(null, { project: null, sessions: [] });
  const search = String(term || "").trim().toLowerCase();
  const ordered = [...sessions].sort((a,b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  for (const session of ordered) {
    const id = projectIdFromSession(session);
    if (!groups.has(id)) groups.set(id, { project: {id, name:"Projeto indisponível", unavailable:true}, sessions: [] });
    const group = groups.get(id);
    const title = String(session.title || "Conversa sem título");
    if (!search || title.toLowerCase().includes(search) || String(group.project?.name || "Sem projeto").toLowerCase().includes(search)) group.sessions.push(session);
  }
  const values = [...groups.values()];
  const general = values.find(group => group.project === null);
  return [...values.filter(g => g.project && !g.project.archived).sort((a,b)=>a.project.name.localeCompare(b.project.name, "pt-BR")), general,
    ...values.filter(g => g.project?.archived).sort((a,b)=>a.project.name.localeCompare(b.project.name, "pt-BR"))].filter(Boolean);
}
function projectList(result) {
  const source = Array.isArray(result) ? result : result?.projects;
  if (!Array.isArray(source)) throw Error("Não foi possível ler a lista de projetos.");
  return source.filter(p => typeof p?.id === "string" && p.id && typeof p.name === "string").map(p => ({...p}));
}
function projectDetail(result) {
  const p = result?.project || result;
  if (!p?.id || typeof p.name !== "string") throw Error("Não foi possível carregar este projeto.");
  return p;
}
const textOr = (v, fallback = "") => typeof v === "string" && v.trim() ? v : fallback;
const countLabel = n => n === 1 ? "1 conversa" : n + " conversas";
export const projectCoordinatorId = id => "project-coordinator-" + id;
export function projectThreadGroup(thread) {
  if (thread.role === "coordinator") return null;
  if (thread.awaitingUser || (thread.active && thread.status === "waiting" && !thread.billingBlocked)) return "waiting";
  if (thread.active || thread.preparing) return "running";
  if (thread.billingBlocked) return "limited";
  if (thread.queued) return "waiting";
  if (thread.interrupted || thread.runStatus === "failed") return "review";
  if (thread.status === "completed" || thread.runStatus === "completed") return "completed";
  return "idle";
}
function shortDate(value) {
  const d = new Date(value || "");
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("pt-BR", { day:"2-digit", month:"short" });
}
export function createProjectsView({doc = document, request, sessions, currentSession, currentProjectId, globalWorkspace,
  openSession, startSession, deleteSession, isBusy, assigned, confirmAction = message => window.confirm(message)}) {
  const $ = id => doc.getElementById(id);
  const main = doc.querySelector("main");
  let items = [], ready = false, error = "", pageOpen = false, detail = undefined, detailError = "", loadSequence = 0, detailSequence = 0;
  let editorId = null, moveId = null, editorSequence = 0, lastPageSignature = "";
  // Project chats belong in the right-hand task board, never the navigation.
  const collapsed = new Set([null]);
  let navigationIntent = 0;
  const coordinatorRequests = new Map();
  let taskEditorProject=null,taskEditorEpoch=0;
  const pinned=new Set();try{for(const id of JSON.parse(globalThis.localStorage?.getItem("noctan.pinnedProjects")||"[]"))if(typeof id==="string")pinned.add(id);}catch{}
  function savePinned(){try{globalThis.localStorage?.setItem("noctan.pinnedProjects",JSON.stringify([...pinned]));}catch{}}
  const colors=new Set(["gold","blue","green","pink","purple","orange","gray"]);
  const iconOf=p=>typeof p?.icon==="string"&&p.icon.length<=16&&p.icon.trim()?p.icon:"◇";
  const colorOf=p=>colors.has(p?.color)?"projectColor-"+p.color:"";
  const tone=name=>[...String(name||"")].reduce((n,c)=>(n+c.charCodeAt(0))%5,0);
  let boardData=null,boardProject=null,boardTab="threads",boardClosed=false,boardInFlight=null,boardNext=0,boardError="",boardSignature="",boardNavOpen=true,boardWide=false,boardFilterActive=false;
  const boardSeen=new Set(),boardSelected=new Set(),boardGroupCollapsed=new Set(["idle","completed"]);
  const navHistory=[];let navIndex=-1,navReplay=false;
  const find = id => items.find(project => project.id === id);
  const make = (tag, className = "", text) => {
    const el = doc.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = String(text);
    return el;
  };
  const button = (text, className, click) => {
    const b = make("button", className, text); b.type = "button"; b.onclick = click; return b;
  };
  const glyphPaths={chevronRight:"m9 5 7 7-7 7",chevronDown:"m5 9 7 7 7-7",plus:"M12 5v14M5 12h14",pin:"M16 9V4m0 5 4 4v2H4v-2l4-4V4m-2 0h12M12 15v7",arrow:"M7 17 17 7M7 7h10v10",close:"m6 6 12 12M18 6 6 18",panel:"M3 4h18v16H3Zm12 0v16",diamond:"m12 3 9 9-9 9-9-9Z",play:"m9 5 11 7-11 7Z"};
  const glyphFallback={chevronRight:"›",chevronDown:"⌄",plus:"+",pin:"☆",arrow:"↗",close:"×",panel:"▥",diamond:"◇",play:"▶"};
  const glyph=(name)=>{
    if(typeof doc.createElementNS!=="function")return make("span","shellLineGlyph",glyphFallback[name]||"");
    const svg=doc.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("class","shellLineGlyph");svg.setAttribute("viewBox","0 0 24 24");svg.setAttribute("aria-hidden","true");
    const path=doc.createElementNS("http://www.w3.org/2000/svg","path");path.setAttribute("d",glyphPaths[name]||glyphPaths.diamond);svg.append(path);return svg;
  };
  const glyphButton=(name,className,click)=>{const b=button("",className,click);b.append(glyph(name));return b;};
  const safeCall = async task => { try { await task(); } catch (err) { detailError = err.message || "Não foi possível concluir."; if(!pageOpen)boardError=detailError; invalidate(); } };
  const invalidate = () => { lastPageSignature = ""; render(); };
  const allGroups = term => groupProjectSessions(items, sessions(), term);
  const active = id => {
    const s = sessions().find(item => item.id === id);
    return Boolean(s?.liveActive || s?.inFlight || s?.pendingPrompt || isBusy(id));
  };
  function switchPage(open) {
    pageOpen = open;
    main?.classList.toggle("projectsOpen", open);
    $("projectsPage").hidden = !open;
    if (open) $("projectBtn").setAttribute("aria-current","page"); else $("projectBtn").removeAttribute("aria-current");
    lastPageSignature = "";
    render();
  }
  function showChat() { switchPage(false); }
  async function openDirectory() {
    navigationIntent++;
    detail = undefined; detailError = ""; detailSequence++;
    switchPage(true); await refresh();
  }
  async function openProject(id, { reload = true } = {}) {
    navigationIntent++;
    detail = id || null; detailError = ""; switchPage(true);
    const seq = ++detailSequence;
    if (!id || !reload) return;
    try {
      const p = projectDetail(await request("/api/projects/" + encodeURIComponent(id)));
      if (seq !== detailSequence) return;
      const next = items.findIndex(item => item.id === p.id);
      if (next < 0) items.push(p); else items[next] = p;
      invalidate();
    } catch {
      if (seq !== detailSequence) return;
      detailError = "Não foi possível atualizar este projeto. Tente novamente.";
      invalidate();
    }
  }
  async function refresh() {
    const seq = ++loadSequence;
    try {
      const list = projectList(await request("/api/projects"));
      if (seq !== loadSequence) return;
      items = list; ready = true; error = "";
    } catch {
      if (seq !== loadSequence) return;
      error = "Não foi possível atualizar os projetos. Suas conversas continuam disponíveis.";
    }
    render();
  }
  function openThread(id, intent) {
    if(intent===undefined) navigationIntent++;
    else if(intent!==navigationIntent)return;
    showChat();
    return openSession(id);
  }
  async function newThread(id) {
    if(id){
      if(!find(id)||find(id).archived){detailError="Escolha um projeto ativo antes de criar a tarefa.";invalidate();return;}
      await openCoordinator(id);
      if(currentProjectId()===id)await addBoardTask();
      return;
    }
    navigationIntent++;
    showChat();return startSession(null);
  }
  function showMove(id) {
    if (active(id)) { detailError = "A conversa ainda está em execução. Aguarde ou pare a execução antes de mover."; invalidate(); return; }
    const session = sessions().find(item => item.id === id);
    if (!session) return;
    moveId = id;
    $("projectMoveName").textContent = textOr(session.title, "Conversa sem título");
    const select = $("projectMoveTarget");
    select.replaceChildren();
    const general = make("option","","Sem projeto"); general.value = ""; select.append(general);
    for (const p of items.filter(p=>!p.archived && !p.unavailable)) { const option = make("option","",p.name); option.value=p.id; select.append(option); }
    const original = projectIdFromSession(session);
    if (original && !find(original)) {
      $("projectMoveError").textContent = "O projeto atual está indisponível; a mudança para outro projeto é explícita.";
    } else $("projectMoveError").textContent = "";
    if (original && !Array.from(select.children).some(option => option.value === original)) {
      const current = make("option","",textOr(find(original)?.name,"Projeto indisponível")+" (atual)"); current.value = original; select.append(current);
    }
    select.value = original || ""; // no automatic reassignment
    $("projectMoveModal").hidden = false;
    select.focus();
  }
  function closeMove() {
    moveId = null; $("projectMoveModal").hidden = true;
    $("projectMoveError").textContent = "";
  }
  async function submitMove(event) {
    event?.preventDefault();
    const id = moveId;
    const session = sessions().find(s=>s.id===id);
    if (!id || !session) return;
    const target = $("projectMoveTarget").value || null;
    const original = projectIdFromSession(session);
    const errorEl = $("projectMoveError");
    if (active(id)) { errorEl.textContent = "A conversa está em execução. Aguarde ou pare antes de mover."; return; }
    if (target === original) { closeMove(); return; }
    if (target && (!find(target) || find(target).archived)) { errorEl.textContent = "Escolha um projeto ativo."; return; }
    const destination = target ? find(target).name : "Sem projeto";
    if (!confirmAction("Mover esta conversa para " + destination + "? O histórico visível acompanha a conversa; revise qualquer rascunho ou anexo ainda não enviado. O próximo turno usa o contexto do destino, sem herdar o contexto de outras conversas do projeto anterior.")) return;
    $("projectMoveSubmit").disabled = true;
    try {
      const result = await request("/api/sessions/" + encodeURIComponent(id) + "/project", {method:"POST", body:JSON.stringify({projectId:target})});
      if (result?.ok !== true || result.sessionId !== id || projectIdFromSession(result) !== target) throw Error("O servidor não confirmou a mudança.");
      // Update the active chat only after authoritative server response.
      await assigned(id, target);
      if (moveId === id) closeMove();
      invalidate();
    } catch (err) {
      if (moveId === id) errorEl.textContent = textOr(err.message,"Não foi possível mover a conversa.");
    } finally { $("projectMoveSubmit").disabled = false; }
  }
  function showEditor(p = null) {
    editorSequence++;
    editorId = p?.id || null;
    $("projectEditorTitle").textContent = p ? "Editar projeto" : "Novo projeto";
    for (const key of ["name","description","workspace","repo","instructions","context"]) $("projectField_" + key).value = textOr(p?.[key]);
    $("projectField_icon").value=textOr(p?.icon);
    $("projectField_color").value=colors.has(p?.color)?p.color:"";
    $("projectField_shareThreadContext").checked = p ? Boolean(p.shareThreadContext) : true;
    $("projectEditorError").textContent = ""; $("projectEditor").hidden = false;
    $("projectField_name").focus();
  }
  function closeEditor() { editorSequence++; editorId = null; $("projectEditor").hidden = true; $("projectEditorError").textContent = ""; }
  async function submitEditor(event) {
    event?.preventDefault();
    const id = editorId, editorEpoch = editorSequence;
    const body = {};
    for (const key of ["name","description","workspace","repo","instructions","context"]) body[key] = $("projectField_" + key).value.trim();
    for(const key of ["icon","color"]){const value=$("projectField_"+key).value.trim();if(value||id&&find(id)?.[key])body[key]=value;}
    body.shareThreadContext = $("projectField_shareThreadContext").checked;
    if (!body.name) { $("projectEditorError").textContent = "Informe o nome do projeto."; return; }
    const previous = id ? find(id) : null;
    if (previous) for (const key of Object.keys(body)) if (body[key] === previous[key] || (typeof body[key] === "string" && !body[key] && !previous[key])) delete body[key];
    if (previous && !Object.keys(body).length) { closeEditor(); return; }
    $("projectEditorSubmit").disabled = true;
    try {
      const p = projectDetail(await request("/api/projects" + (id ? "/" + encodeURIComponent(id) : ""), { method: id ? "PATCH" : "POST", body: JSON.stringify(body) }));
      if (id && p.id !== id) throw Error("O servidor não confirmou a edição do projeto.");
      const next = items.findIndex(item=>item.id===p.id);
      if(next < 0) items.push(p); else items[next]=p;
      if (editorSequence === editorEpoch) { closeEditor(); if(id===currentProjectId()&&!pageOpen)invalidate();else await openProject(p.id, {reload:false}); }
      await refresh();
    } catch (err) {
      if (editorSequence === editorEpoch && !$("projectEditor").hidden) $("projectEditorError").textContent = textOr(err.message,"Não foi possível salvar o projeto.");
    } finally { $("projectEditorSubmit").disabled = false; }
  }
  async function archiveProject(p) {
    const archived = !p.archived;
    if (!confirmAction((archived ? "Arquivar" : "Reativar") + " " + p.name + "? O histórico das conversas não será apagado.")) return;
    try {
      const updated = projectDetail(await request("/api/projects/" + encodeURIComponent(p.id),{method:"PATCH",body:JSON.stringify({archived})}));
      if (updated.id !== p.id || Boolean(updated.archived) !== archived) throw Error("O servidor não confirmou a mudança.");
      items = items.map(x=>x.id===p.id ? updated : x); invalidate(); await refresh();
    } catch (err) { detailError = textOr(err.message,"Não foi possível alterar o projeto."); invalidate(); }
  }
  function renderSidebar() {
    const el = $("sessions");
    el.replaceChildren();
    const groups=allGroups($("sessionSearch").value).sort((a,b)=>Number(pinned.has(b.project?.id))-Number(pinned.has(a.project?.id)));
    const validProjects=groups.filter(g=>g.project?.id&&!g.project.archived&&!g.project.unavailable);
    $("shellProjectSection").textContent=validProjects.length&&validProjects.every(g=>pinned.has(g.project.id))?"Fixados":validProjects.some(g=>pinned.has(g.project.id))?"Fixados e projetos":"Projetos";
    for (const group of groups) {
      const p = group.project, id = p?.id || null, search = $("sessionSearch").value.trim();
      if (search && !group.sessions.length && !(p?.name || "Sem projeto").toLowerCase().includes(search.toLowerCase())) continue;
      const container=make("div","projectSidebarGroup");
      const head=make("div","projectSidebarHead");
      if(id){
        head.classList.add("projectHomeRow");
        const title=button("","projectGroupName",()=>safeCall(()=>p?.unavailable?openProject(id):openCoordinator(id,{search:search&&!p.name.toLowerCase().includes(search.toLowerCase())?search:""})));
        const mark=make("span","projectNavMark tone"+tone(p?.name)+" "+colorOf(p),iconOf(p));mark.setAttribute("aria-hidden","true");
        title.append(mark,make("span","projectNavName",p?.name||"Projeto indisponível"));
        title.title=p?.name||"Projeto indisponível";
        title.setAttribute("aria-label","Abrir coordenador de "+title.title);
        if(id===currentProjectId()||(pageOpen&&detail===id)){head.classList.add("selected");title.setAttribute("aria-current","page");}
        if(p?.archived)title.classList.add("archived");
        const pin=glyphButton("pin","projectGroupPin",()=>{if(pinned.has(id))pinned.delete(id);else pinned.add(id);savePinned();renderSidebar();});
        pin.title=pinned.has(id)?"Desafixar projeto":"Fixar projeto";pin.setAttribute("aria-label",pin.title);pin.setAttribute("aria-pressed",String(pinned.has(id)));pin.disabled=Boolean(p?.unavailable);
        head.append(title,pin);container.append(head);el.append(container);
        continue; // precisely one navigation row per project, even when searching
      }
      const toggle=glyphButton(collapsed.has(null)?"chevronRight":"chevronDown","projectGroupToggle",()=>{if(collapsed.has(null))collapsed.delete(null);else collapsed.add(null);renderSidebar();});
      toggle.setAttribute("aria-label",(collapsed.has(null)?"Expandir ":"Recolher ")+"conversas sem projeto");
      toggle.setAttribute("aria-expanded",String(!collapsed.has(null)||Boolean(search)));
      const title=button("Sem projeto","projectGroupName",()=>safeCall(()=>openProject(null)));
      title.title="Conversas sem projeto";
      const count=make("span","projectGroupCount",group.sessions.length);
      const add=glyphButton("plus","projectGroupNew",()=>newThread(null));add.title="Nova conversa sem projeto";add.setAttribute("aria-label",add.title);
      head.append(toggle,title,count,add);container.append(head);
      if (!collapsed.has(id) || search) for (const s of group.sessions) {
        const row = make("div","sessionRow projectSessionRow" + (currentSession() === s.id ? " active" : ""));
        const b = button(textOr(s.title,"Conversa sem título"),"session",()=>safeCall(()=>openThread(s.id)));
        b.title = textOr(s.title,"Conversa sem título");
        if (s.liveActive) { const dot = make("span","projectRunDot"); dot.setAttribute("aria-label","Em execução"); row.append(dot); }
        const move = glyphButton("arrow","projectRowMove",()=>showMove(s.id));
        move.title="Mover conversa"; move.setAttribute("aria-label","Mover conversa"); move.disabled=active(s.id)||Boolean(s.projectRole);
        const del = glyphButton("close","sessionDelete",()=>safeCall(()=>deleteSession(s.id,textOr(s.title,"Conversa"))));
        del.title="Apagar conversa"; del.setAttribute("aria-label","Apagar conversa"); del.disabled=active(s.id)||s.projectRole==="coordinator";
        row.append(b,move,del); container.append(row);
      }
      if (!group.sessions.length && !collapsed.has(id)) container.append(make("div","projectSidebarEmpty",search?"Nenhum resultado":"Nenhuma conversa"));
      el.append(container);
    }
  }
  function renderContext() {
    const id = currentProjectId(), p = find(id);
    const badge = $("threadProjectBadge");
    main?.classList.toggle("coordinatorChat",Boolean(id&&sessions().find(s=>s.id===currentSession())?.projectRole==="coordinator"));
    badge.textContent = id ? textOr(p?.name,"Projeto indisponível") : "Sem projeto";
    badge.title = id ? "Abrir o projeto desta conversa" + (p?.workspaceConnected ? " · Pasta própria conectada" : " · Pasta própria não confirmada") : "Ver conversas sem projeto";
    badge.classList.toggle("assigned",Boolean(id));
    badge.classList.toggle("archived",Boolean(p?.archived));
    for(let i=0;i<5;i++)badge.classList.toggle("tone"+i,Boolean(id)&&i===tone(p?.name));
    badge.setAttribute("data-project-icon",iconOf(p));
    for(const color of colors)badge.classList.toggle("projectColor-"+color,p?.color===color);
    badge.onclick = () => safeCall(()=>id&&p&&!p.unavailable?openCoordinator(id):openProject(id));
    $("projectCustomizeBtn").hidden=!p||Boolean(p.unavailable);
    $("projectCustomizeBtn").onclick=()=>showEditor(p);
    const workspace = id && !p ? "Workspace não confirmado" : textOr(p?.effectiveWorkspace, textOr(p?.workspace, textOr(globalWorkspace(),"Configure seu workspace")));
    const label = [workspace, textOr(p?.repo)].filter(Boolean).join(" · ");
    $("workspaceLabel").textContent = label; $("workspaceLabel").title=label;
    $("threadProjectMove").hidden = !currentSession();
    $("threadProjectMove").disabled = Boolean(currentSession() && (active(currentSession()) || sessions().find(s=>s.id===currentSession())?.projectRole));
    $("threadProjectMove").onclick = () => showMove(currentSession());
  }
  function projectIcon(name,p) { const icon=make("span","projectIcon tone"+tone(name)+" "+colorOf(p),p?iconOf(p):textOr(name,"?").trim().slice(0,2).toUpperCase()); icon.setAttribute("aria-hidden","true"); return icon; }
  function makeCard(group) {
    const p=group.project, name=p?.name||"Sem projeto", card=make("article","projectCard" + (p?.archived?" archived":""));
    const top=make("div","projectCardTop"), heading=make("div","projectCardHeading");
    heading.append(make("h3","",name),make("small","",p?.archived?"Arquivado":p?.unavailable?"Indisponível":countLabel(group.sessions.length)));
    const openHome=()=>safeCall(()=>p&&!p.unavailable?openCoordinator(p.id):openProject(p?.id||null));
    const openArrow=glyphButton("chevronRight","projectCardArrow",openHome);openArrow.title="Abrir "+name;openArrow.setAttribute("aria-label",openArrow.title);
    top.append(projectIcon(name,p),heading,openArrow);
    card.append(top,make("p","projectCardDescription",textOr(p?.description,p?"Sem descrição":"Conversas avulsas, sem instruções de projeto.")));
    if(p?.repo || p?.workspace) {
      const details=make("div","projectCardMeta");
      if (p.repo) details.append(make("span","projectMetaRepo","Repositório · "+p.repo));
      if (p.workspace) details.append(make("span","projectMetaPath",p.workspace)); card.append(details);
    }
    const bottom=make("div","projectCardBottom");
    bottom.append(make("span","projectContextTag",p?.workspaceConnected?"Pasta conectada":p?.workspace?"Pasta indisponível":p?"Pasta própria pendente":"Sem contexto de projeto"),
      button(p?"Abrir coordenador":"Abrir","projectCardOpen",openHome));
    if(p)bottom.append(button("Gerenciar","ghost",()=>safeCall(()=>openProject(p.id))));
    card.append(bottom); return card;
  }
  function renderThreadRow(s) {
    const row=make("div","projectThreadRow"+(currentSession()===s.id?" active":""));
    const left=button("","projectThreadOpen",()=>safeCall(()=>openThread(s.id)));
    const icon=make("span","projectThreadIcon","◌"), label=make("span","projectThreadLabel");
    label.append(make("strong","",textOr(s.title,"Conversa sem título")),make("small","",s.liveActive?"Em execução":s.inFlight?"Interrompida":s.pendingPrompt?"Tarefa pendente":shortDate(s.updatedAt)||"Sem atividade recente"));
    left.append(icon,label);
    const move=button("Mover","projectThreadMove",()=>showMove(s.id)); move.disabled=active(s.id)||Boolean(s.projectRole);
    move.title=move.disabled?"A conversa precisa estar parada":"Vincular a outro projeto ou separar";
    row.append(left,move); return row;
  }
  function renderPage() {
    if(!pageOpen) return;
    const groups=allGroups(""), p=typeof detail==="string"?find(detail):null;
    const sig=JSON.stringify([detail,ready,error,detailError,items,groups.map(g=>[g.project?.id,g.sessions.map(s=>[s.id,s.title,s.updatedAt,s.liveActive,s.inFlight,Boolean(s.pendingPrompt),active(s.id)])]),currentSession()]);
    if (sig===lastPageSignature) return;
    lastPageSignature=sig;
    const root=$("projectContent"); root.replaceChildren();
    const hero=make("div","projectHero"), body=make("div","projectHeroText");
    const actions=make("div","projectHeroActions");
    body.append(make("div","projectEyebrow",detail===undefined?"ORGANIZE SEU TRABALHO":"PROJETOS / "+(p?.name||"Sem projeto")));
    body.append(make("h2","projectTitle",detail===undefined?"Projetos":p?.name || (detail===null?"Sem projeto":"Projeto indisponível")));
    body.append(make("p","projectIntro",detail===undefined?"Concentre cada projeto em seu próprio espaço. Organize conversas, pasta, repositório e contexto.":textOr(p?.description,detail===null?"Conversas sem vínculo com um projeto.":"Instruções e contexto deste projeto ficam separados dos demais.")));
    if(detail===undefined) actions.append(button("Importar projetos","ghost",()=>mountProjectImport({doc,request,onImported:refresh})),button("+ Novo projeto","primary",()=>showEditor()));
    else {
      actions.append(button("Todos os projetos","ghost",()=>safeCall(openDirectory)));
      if(detail===null || (p&&!p.archived)) actions.append(button(detail===null?"+ Nova conversa":"+ Nova tarefa","primary",()=>safeCall(()=>newThread(detail))));
      if(p&&!p.archived) actions.append(button("Abrir coordenador","primary",()=>safeCall(()=>openCoordinator(p.id))));
      if(p) actions.append(button("Editar","ghost",()=>showEditor(p)));
    }
    hero.append(body,actions);root.append(hero);
    if(error||detailError) { const status=make("div","projectNotice",detailError||error);status.setAttribute("role","status");root.append(status); }
    if(!ready && !items.length && detail===undefined) {
      if(!error) root.append(make("div","projectNotice","Carregando seus projetos..."));
    }
    if(detail===undefined) {
      const activeProjects=groups.filter(g=>g.project&&!g.project.archived), archived=groups.filter(g=>g.project?.archived);
      const section=make("div","projectSectionHead");section.append(make("h3","","Seus projetos"),make("small","",activeProjects.length+" ativos"));root.append(section);
      const grid=make("div","projectGrid");
      for(const group of activeProjects) grid.append(makeCard(group));
      const add=button("","projectNewCard",()=>showEditor()); add.append(make("span","projectNewMark","+"),make("strong","","Criar projeto"),make("small","","Defina o contexto e a pasta de trabalho"));
      grid.append(add);root.append(grid);
      const general=make("div","projectSectionHead");general.append(make("h3","","Conversas avulsas"),make("small","","Sem associação automática"));root.append(general);
      const unassigned=groups.find(g=>!g.project);if(unassigned) {const misc=make("div","projectGrid");misc.append(makeCard(unassigned));root.append(misc);}
      if(archived.length) {root.append(make("h3","projectArchivedTitle","Arquivados"));const g=make("div","projectGrid");for(const a of archived)g.append(makeCard(a));root.append(g);}
      return;
    }
    if(p) {
      const meta=make("div","projectDetailMeta");
      const destination=make("div","projectDetailCard");
      const connection=make("div","projectFolderStatus "+(p.workspaceConnected?"connected":"pending"),p.workspaceConnected?"● Pasta própria conectada":p.workspace?"● Pasta própria indisponível":"○ Pasta própria não configurada");
      destination.append(make("h3","","Onde as tarefas trabalham"),connection,make("small","",p.workspace?"PASTA LOCAL":"PASTA HERDADA DO WORKSPACE GERAL"),make("strong","",textOr(p.effectiveWorkspace,textOr(p.workspace,"Workspace geral do Noctan"))), make("small","","REPOSITÓRIO"),make("strong","",textOr(p.repo,"Não informado")));
      if (!p.workspaceConnected) { destination.append(make("p","","Para encaminhamento automático de tarefas, conecte uma pasta própria acessível neste computador."),button("Conectar pasta","projectCardOpen",()=>{showEditor(p);$("projectField_workspace").focus();})); }
      else if(!p.effectiveWorkspaceConnected)destination.append(make("small","","Confirme o caminho antes de executar tarefas."));
      const context=make("div","projectDetailCard");context.append(make("h3","","Contexto do projeto"),make("p","",p.shareThreadContext?"Até 6 outras conversas deste projeto, com até 2 mensagens recentes cada e limite total de 6.500 caracteres. Sem anexos, sem conversas ativas ou interrompidas e sem outros projetos.":"Cada conversa usa apenas seu histórico, além das instruções e do contexto do próprio projeto."));
      context.append(make("small","",p.instructions?"Instruções configuradas":"Sem instruções adicionais"),make("small","",p.context?"Contexto configurado":"Sem contexto adicional"));
      meta.append(destination,context);root.append(meta);
    }
    const group=groups.find(g=>(g.project?.id||null)===(detail||null));
    const section=make("div","projectSectionHead");section.append(make("h3","","Conversas"),make("small","",countLabel(group?.sessions.length||0)));
    root.append(section);
    const table=make("div","projectThreadList");
    if(group?.sessions.length) for(const s of group.sessions)table.append(renderThreadRow(s));
    else {const empty=make("div","projectThreadsEmpty");empty.append(make("strong","","Ainda não há conversas"),make("p","","Comece uma conversa e ela aparecerá aqui."));table.append(empty);}
    root.append(table);
    if(p) {const foot=make("div","projectDetailFooter");foot.append(button(p.archived?"Reativar projeto":"Arquivar projeto","ghost",()=>safeCall(()=>archiveProject(p))),make("small","","Arquivar não apaga conversas."));root.append(foot);}
  }
  function existingCoordinator(id) {
    const expected=projectCoordinatorId(id);
    const session=sessions().find(s=>s.id===expected&&s.projectRole==="coordinator"&&projectIdFromSession(s)===id);
    return session?.id||(boardData?.projectId===id&&boardData.coordinatorId===expected?expected:null);
  }
  async function ensureCoordinator(id) {
    const p=find(id);
    if(!p||p.unavailable)throw Error("Projeto indisponível.");
    const existing=existingCoordinator(id);
    if(existing)return existing; // read-only navigation: do not POST if known
    if(p.archived) return null;
    let pending=coordinatorRequests.get(id);
    if(!pending){
      pending=request("/api/projects/"+encodeURIComponent(id)+"/coordinator",{method:"POST",body:"{}"})
        .then(r=>{if(r?.projectId!==id||r.sessionId!==projectCoordinatorId(id))throw Error("O servidor não confirmou o coordenador deste projeto.");return r.sessionId;})
        .finally(()=>coordinatorRequests.delete(id));
      coordinatorRequests.set(id,pending);
    }
    return pending;
  }
  async function openCoordinator(id,{search=""}={}) {
    if(!id)return;
    const intent=++navigationIntent;
    const sessionId=await ensureCoordinator(id);
    if(intent!==navigationIntent)return; // delayed response must not steal another project's view
    if(!sessionId){await openProject(id);return;} // archived, no new identity
    boardClosed=false;boardNext=0;boardTab="threads";
    if(currentSession()===sessionId&&currentProjectId()===id)showChat();
    else await openThread(sessionId,intent);
    if(intent!==navigationIntent||currentProjectId()!==id)return;
    if(search) $("projectBoardSearch").value=search;
    renderBoard();
    await refreshBoard(true);
  }
  async function refreshBoard(force=false) {
    const id=currentProjectId();
    if(!$("projectBoard")||!id||pageOpen||boardClosed||(!force&&boardInFlight?.id===id)||(!force&&Date.now()<boardNext))return;
    const token={id};boardInFlight=token;boardNext=Date.now()+2500;
    try {
      const r=await request("/api/projects/"+encodeURIComponent(id)+"/board");
      if(boardInFlight!==token||id!==currentProjectId()||r.projectId!==id)return;
      boardData=r;boardError="";
      for(const task of r.threads||[])if(task.queued&&!boardSeen.has(task.id)){boardSeen.add(task.id);boardSelected.add(task.id);}
      renderBoard();
    }catch(e){if(boardInFlight===token&&id===currentProjectId()){boardError=e.message||"Não foi possível atualizar as threads.";renderBoard();}}
    finally{if(boardInFlight===token)boardInFlight=null;}
  }
  function closeTaskEditor() {
    taskEditorEpoch++;taskEditorProject=null;
    $("projectTaskEditor").hidden=true;$("projectTaskSubmit").disabled=false;
    $("projectTaskTitle").value="";$("projectTaskPrompt").value="";$("projectTaskError").textContent="";
  }
  async function addBoardTask() {
    const id=currentProjectId();if(!id||!find(id)||find(id).archived)return;
    if(!existingCoordinator(id)){await openCoordinator(id);if(currentProjectId()!==id||!existingCoordinator(id))return;}
    if(taskEditorProject!==id){closeTaskEditor();taskEditorProject=id;}
    boardTab="threads";boardClosed=false;renderBoard();
    $("projectTaskEditor").hidden=false;
    $("projectTaskTitle").focus();
  }
  async function submitBoardTask(event) {
    event?.preventDefault();
    const id=taskEditorProject,epoch=taskEditorEpoch;
    if(!id||currentProjectId()!==id||!existingCoordinator(id)||$("projectTaskSubmit").disabled)return;
    const title=$("projectTaskTitle").value.trim(),prompt=$("projectTaskPrompt").value.trim();
    const error=$("projectTaskError");
    if(!title||!prompt){error.textContent="Informe o título e as instruções.";return;}
    $("projectTaskSubmit").disabled=true;
    try{
      // This only creates an idempotent proposal under the existing coordinator;
      // the explicit Disparar lote action remains the sole execution path.
      await request("/api/projects/"+encodeURIComponent(id)+"/proposals",{method:"POST",body:JSON.stringify({tasks:[{title,prompt}]})});
      if(taskEditorEpoch===epoch&&currentProjectId()===id){closeTaskEditor();await refreshBoard(true);}
    }catch(e){if(taskEditorEpoch===epoch&&currentProjectId()===id)error.textContent=e.message||"Não foi possível propor a tarefa.";}
    finally{if(taskEditorEpoch===epoch)$("projectTaskSubmit").disabled=false;}
  }
  async function dispatchBoard() {
    const id=currentProjectId(),data=boardData;
    const tasks=(data?.threads||[]).filter(t=>t.queued&&boardSelected.has(t.id));
    if(!id||data?.projectId!==id||!tasks.length)return;
    const model=data.model;if(!model)return;
    if(!confirmAction("Disparar "+tasks.length+" tarefa(s) de "+(find(id)?.name||"projeto")+" com "+model.provider+" / "+model.model+" ("+model.effort+")? Usa a API já configurada; as tarefas começam em paralelo.\n\n"+tasks.map(t=>t.title).join("\n")))return;
    const launch=$("projectBoardLaunch");launch.disabled=true;
    try {
      const r=await request("/api/projects/"+encodeURIComponent(id)+"/dispatch",{method:"POST",body:JSON.stringify({ids:tasks.map(t=>t.id),model,resumeOnRestart:$("projectBoardResume").checked})});
      if(r?.projectId!==id||!Array.isArray(r.accepted)||r.accepted.length!==tasks.length)throw Error("O servidor não confirmou o lote.");
      if(currentProjectId()===id){boardError="Lote encaminhado. Aguarde o status real de cada tarefa.";await refreshBoard(true);}
    }catch(e){if(currentProjectId()===id){boardError=e.message;renderBoard();}}
    finally{if(currentProjectId()===id)launch.disabled=false;}
  }
  function renderBoard() {
    const panel=$("projectBoard"); if(!panel)return;
    const id=currentProjectId(),p=find(id);
    if(boardProject!==id) {
      closeTaskEditor();
      boardProject=id;boardData=null;boardInFlight=null;boardTab="threads";boardClosed=false;boardNext=0;boardError="";boardSignature="";boardWide=false;boardFilterActive=false;
      boardSeen.clear();boardSelected.clear();boardGroupCollapsed.clear();boardGroupCollapsed.add("idle");boardGroupCollapsed.add("completed");$("projectBoardSearch").value="";$("projectBoardResume").checked=false;
    }
    const showPanel=Boolean(id&&p&&!pageOpen&&!boardClosed);
    panel.hidden=!showPanel;main?.classList.toggle("projectBoardOpen",showPanel);
    main?.classList.toggle("projectBoardNavOpen",showPanel&&boardNavOpen);
    main?.classList.toggle("shellNavClosed",!boardNavOpen);
    main?.classList.toggle("projectBoardWide",showPanel&&boardWide);
    $("projectBoardNavToggle").hidden=boardNavOpen;
    $("projectBoardNavToggle").setAttribute("aria-expanded",String(boardNavOpen));
    $("shellSidebarResize").hidden=!boardNavOpen;
    $("shellSidebarClose").setAttribute("aria-expanded",String(boardNavOpen));
    $("projectLibraryBtn").disabled=!id||!p||pageOpen;
    $("projectLibraryBtn").setAttribute("aria-pressed",String(showPanel&&boardTab==="artifacts"));
    $("projectBoardNavToggle").title=boardNavOpen?"Ocultar navegação":"Mostrar navegação";
    $("projectBoardNavToggle").setAttribute("aria-label",$("projectBoardNavToggle").title);
    $("projectFocusSettings").hidden=false;
    $("projectBoardExpand").setAttribute("aria-pressed",String(boardWide));
    $("projectBoardExpand").setAttribute("aria-label",boardWide?"Restaurar proporção do painel":"Ampliar painel");
    $("projectBoardExpand").title=boardWide?"Restaurar proporção":"Ampliar painel";
    $("projectBoardToggle").hidden=!id||pageOpen;
    const boardToggle=$("projectBoardToggle");
    boardToggle.replaceChildren(glyph("panel"));boardToggle.title=showPanel?"Recolher painel":"Threads do projeto";
    boardToggle.setAttribute("aria-label",boardToggle.title);
    boardToggle.setAttribute("aria-expanded",String(showPanel));
    if(!showPanel)return;
    $("projectBoardName").textContent=p.name;
    const boardMark=$("projectBoardMark");boardMark.textContent=iconOf(p);boardMark.className="boardProjectMark tone"+tone(p.name)+" "+colorOf(p);
    const term=$("projectBoardSearch").value.trim().toLowerCase();
    const tasks=[...new Map((boardData?.threads||[]).filter(t=>typeof t?.id==="string").map(t=>[t.id,t])).values()];
    const sig=JSON.stringify([boardTab,term,boardData,boardError,[...boardSelected],[...boardGroupCollapsed],boardFilterActive,currentSession(),p.updatedAt,Math.floor(Date.now()/60000)]);
    if(sig===boardSignature)return;
    boardSignature=sig;
    $("projectBoardThreadsTab").classList.toggle("selected",boardTab==="threads");
    $("projectBoardContextTab").classList.toggle("selected",boardTab==="context");
    $("projectBoardThreadsTab").setAttribute("aria-pressed",String(boardTab==="threads"));
    $("projectBoardContextTab").setAttribute("aria-pressed",String(boardTab==="context"));
    $("projectBoardThreadCount").textContent=String(tasks.filter(t=>t.role!=="coordinator").length);
    $("projectBoardSearch").hidden=boardTab!=="threads";
    $("projectBoardSearchRow").hidden=boardTab!=="threads";
    $("projectTaskEditor").hidden=boardTab!=="threads"||taskEditorProject!==id;
    $("projectBoardFilter").setAttribute("aria-pressed",String(boardFilterActive));
    const content=$("projectBoardContent");content.replaceChildren();
    const action=$("projectBoardActions");
    action.hidden=boardTab!=="threads"||!tasks.some(t=>t.queued);
    $("projectBoardError").textContent=boardError;
    // Limits belong to the affected thread, not a stale blanket banner.
    const limit=$("projectBoardLimit");limit.hidden=true;limit.textContent="";
    $("projectBoardAdd").disabled=Boolean(p.archived);
    if(boardTab==="context"){
      const field=(label,value)=>{const card=make("div","boardContextCard");card.append(make("small","",label),make("p","",value||"Não informado"));content.append(card);};
      field("PASTA PRÓPRIA",p.workspace||"Ainda não conectada");field("REPOSITÓRIO",p.repo);field("INSTRUÇÕES",p.instructions);field("CONTEXTO",p.context);
      field("COMPARTILHAMENTO",p.shareThreadContext?"Trechos recentes de outras threads deste projeto, com os limites e filtros configurados.":"Somente histórico da própria conversa.");
      content.append(button("Editar contexto e pasta","ghost",()=>showEditor(p)));
      return;
    }
    const coord=tasks.find(t=>t.role==="coordinator"&&t.id===projectCoordinatorId(id)) ||
      (existingCoordinator(id)?{id:existingCoordinator(id)}:null);
    // Do not show another coordinator card in its own conversation. From a
    // worker the control is real navigation to the already persisted session.
    if(currentSession()!==projectCoordinatorId(id)){
      const pin=button("","boardCoordinator",()=>safeCall(()=>openCoordinator(id)));
      pin.title="Chat principal que organiza as tarefas";pin.disabled=Boolean(p.archived&&!coord);
      const pinLabel=make("span","boardCoordinatorCopy");
      pinLabel.append(make("strong","",coord?"Voltar ao coordenador":"Criar coordenador"),make("small","",coord?"Conversa principal do projeto":"Organize as tarefas em uma conversa principal"));
      const mark=make("span","boardCoordinatorMark");mark.append(glyph("diamond"));
      const arrow=make("span","boardCoordinatorArrow");arrow.append(glyph("chevronRight"));
      pin.append(mark,pinLabel,arrow);content.append(pin);
    }
    if(!boardData){content.append(make("p","boardEmpty","Carregando o quadro do projeto…"));return;}
    const prValid=pr=>typeof pr?.url==="string"&&/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(pr.url)&&/^\d+$/.test(String(pr.number));
    const prs=(boardData.pullRequests||[]).filter(prValid);
    const appendPrs=(parent,items,loose=false)=>{
      if(!items.length)return;
      const links=make("div","boardPrLinks"+(loose?" boardLooseLinks":""));
      for(const pr of items){
        const verified=typeof pr.checkedAt==="string"&&Number.isFinite(Date.parse(pr.checkedAt))&&["OPEN","MERGED","CLOSED"].includes(pr.state);
        const status=verified?pr.state.toLowerCase():"unknown";
        const link=make("a","boardPrLink "+status);
        link.href=pr.url;link.target="_blank";link.rel="noopener noreferrer";
        const glyph=make("span","boardPrGlyph");
        if(typeof doc.createElementNS==="function"){const svg=doc.createElementNS("http://www.w3.org/2000/svg","svg");svg.setAttribute("viewBox","0 0 20 20");svg.setAttribute("aria-hidden","true");const path=doc.createElementNS("http://www.w3.org/2000/svg","path");path.setAttribute("d","M6 5v10m0-5c6 0 8 1 8 5M6 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm8 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z");svg.append(path);glyph.append(svg);}else glyph.textContent="⑂";
        link.append(glyph,make("span","","#"+pr.number));
        const detail=verified?(status==="open"?(pr.isDraft?"Rascunho aberto":"Aberto"):status==="merged"?"Mesclado":"Fechado"):"Status não verificado";
        link.title="PR #"+pr.number+" · "+detail;link.setAttribute("aria-label",link.title);
        links.append(link);
      }
      parent.append(links);
    };
    const artValid=item=>typeof item?.name==="string"&&/^[A-Za-z0-9._-]{1,250}$/.test(item.name)&&item.name!=="."&&item.name!==".."&&item.url==="/api/attachments/"+encodeURIComponent(item.name);
    const artifacts=(boardData.artifacts||[]).filter(artValid);
    function appendArtifacts(parent,items,library=false){
      if(!items.length)return;
      const wrap=make("div","boardArtifactCarousel");
      const strip=make("div","boardArtifactStrip"+(library?" boardLibraryStrip":""));
      strip.setAttribute("aria-label","Artefatos, deslize para ver mais");
      strip.setAttribute("tabindex","0");
      for(const item of items){
        const ext=item.name.split(".").at(-1).toLowerCase(),video=["mp4","webm"].includes(ext);
        const card=make(video?"div":"a","boardArtifact");if(!video){card.href=item.url;card.target="_blank";card.rel="noopener noreferrer";}card.title=item.name;
        const preview=make("span","boardArtifactPreview");
        if(["png","jpg","jpeg","webp","gif","bmp"].includes(ext)){
          const img=make("img","");img.src=item.url;img.alt="";img.loading="lazy";
          img.onerror=()=>{preview.replaceChildren(make("span","",ext.toUpperCase()));};preview.append(img);
        }else if(video){
          const play=glyphButton("play","boardVideoPlay",()=>{
            const player=make("video","boardVideo");player.controls=true;player.playsInline=true;player.preload="metadata";player.src=item.url;
            player.setAttribute("aria-label",item.name);preview.replaceChildren(player);
            player.play()?.catch(()=>{});
          });play.title="Reproduzir "+item.name;play.setAttribute("aria-label",play.title);preview.append(play);
        }else preview.append(make("span","",ext===item.name.toLowerCase()?"ARQ":ext.slice(0,8).toUpperCase()));
        const thread=tasks.find(t=>t.id===item.sessionId),label=make("span","boardArtifactCopy");
        label.append(make("strong","",item.name),make("small","",library?(thread?.title||"Anexo do projeto"):"Arquivo da thread"));
        card.append(preview,label);strip.append(card);
      }
      wrap.append(strip);
      if(items.length>1){const next=glyphButton("chevronRight","boardArtifactNext",()=>strip.scrollBy?.({left:Math.max(150,strip.clientWidth*.8),behavior:"smooth"}));next.setAttribute("aria-label","Mais artefatos");wrap.append(next);}
      parent.append(wrap);
    }
    if(boardTab==="artifacts"){
      const library=make("section","boardArtifacts"),title=make("div","boardArtifactTitle");
      title.append(make("strong","","Sua biblioteca · anexos do projeto"),make("span","",artifacts.length));library.append(title);
      appendArtifacts(library,artifacts,true);
      if(!artifacts.length)library.append(make("small","boardEmpty","Nenhum anexo neste projeto."));
      content.append(library);return;
    }
    // Links/attachments without a thread reference remain reachable and are
    // labelled as project artifacts; normal thread items appear beside that thread.
    const orphanPrs=prs.filter(pr=>!pr.sessionId||pr.sessionId===coord?.id||!tasks.some(t=>t.id===pr.sessionId));
    const orphanArtifacts=artifacts.filter(item=>!item.sessionId||item.sessionId===coord?.id||!tasks.some(t=>t.id===item.sessionId));
    if(orphanPrs.length||orphanArtifacts.length){
      const related=make("section","boardArtifacts");
      related.append(make("div","boardArtifactTitle","Artefatos"));
      appendPrs(related,orphanPrs,true);appendArtifacts(related,orphanArtifacts,true);content.append(related);
    }
    const relativeTime=value=>{
      const date=new Date(value||""),ms=date.getTime();if(!Number.isFinite(ms))return "";
      const mins=Math.floor((Date.now()-ms)/60000);
      if(mins>=0&&mins<60)return mins===0?"Agora":mins+" min";
      if(mins>=60&&mins<1440)return Math.floor(mins/60)+" h";
      return date.toLocaleDateString("pt-BR",{day:"2-digit",month:"short"});
    };
    const statusGroups=[["running","Trabalhando"],["waiting","Aguardando você"],["limited","Limite do provedor"],["review","Interrompidas e falhas"],["idle","Sem atividade"],["completed","Resolvidos"]];
    let shown=0;
    for(const [key,groupLabel] of statusGroups){
      if(boardFilterActive&&["idle","completed"].includes(key))continue;
      const matches=tasks.filter(t=>projectThreadGroup(t)===key&&(!term||String(t.title||"").toLowerCase().includes(term)));
      if(!matches.length)continue;
      shown+=matches.length;
      const section=make("section","boardGroup");
      const expanded=Boolean(term)||!boardGroupCollapsed.has(key);
      const head=button("","boardGroupHead",()=>{
        if(boardGroupCollapsed.has(key))boardGroupCollapsed.delete(key);else boardGroupCollapsed.add(key);renderBoard();
      });
      head.setAttribute("aria-expanded",String(expanded));if(term)head.disabled=true;
      const headLabel=make("span","boardGroupLabel");
      const chevron=make("span","boardGroupChevron");chevron.append(glyph(expanded?"chevronDown":"chevronRight"));
      headLabel.append(make("strong","",groupLabel),make("span","boardGroupCount","· "+matches.length),chevron);
      head.append(headLabel);section.append(head);
      const body=make("div","boardGroupBody");body.hidden=!expanded;
      for(const t of matches){
        const row=make("div","boardThread"+(t.id===currentSession()?" selected":""));
        const link=button("","boardThreadLink",()=>safeCall(()=>openThread(t.id)));
        const dot=make("span","boardStatus "+key+(t.active&&key==="running"?" live":"")),label=make("span","boardThreadCopy");
        const time=relativeTime(t.updatedAt);
        const detail=key==="limited"?"Limite registrado · reset não informado"+(t.interrupted?" · abrir para revisar retomada":""):t.queued?"Proposta · revisar e disparar":t.preparing?"Encaminhando":t.active&&key==="waiting"?"Autorização ou pergunta pendente":t.active?"Execução ativa":t.interrupted?"Interrompida · abrir para revisar":t.runStatus==="failed"?"Execução com erro":key==="completed"?"Concluída":"Sem atividade";
        const role=t.role==="worker"?"Tarefa":"Conversa";
        link.title=(t.role==="worker"?"Tarefa do coordenador":"Conversa do projeto")+" · "+detail;
        const title=make("span","boardThreadHeading");title.append(make("strong","",t.title||"Conversa"));
        if(time){const stamp=make("time","boardThreadTime",time);stamp.title=t.updatedAt;title.append(stamp);}
        label.append(title,make("small","",role+" · "+detail));link.append(dot,label);row.append(link);
        if(t.queued){
          const check=make("input","boardSelect");check.type="checkbox";check.checked=boardSelected.has(t.id);check.setAttribute("aria-label","Selecionar "+t.title);
          check.onchange=()=>{if(check.checked)boardSelected.add(t.id);else boardSelected.delete(t.id);renderBoard();};row.append(check);
          const details=make("details","boardPrompt");details.append(make("summary","","Ver instruções"),make("p","",t.pendingPrompt||""));row.append(details);
        }
        const linked=prs.filter(pr=>pr.sessionId===t.id),media=artifacts.filter(item=>item.sessionId===t.id);
        if(linked.length||media.length){const extras=make("div","boardThreadExtras");appendPrs(extras,linked,true);appendArtifacts(extras,media);row.append(extras);}
        if(t.launchError)row.append(make("small","boardLaunchError",t.launchError));
        body.append(row);
      }
      section.append(body);content.append(section);
    }
    if(!shown)content.append(make("small","boardEmpty",term?"Nenhuma thread encontrada":boardFilterActive?"Nenhuma tarefa ativa ou pendente":"As tarefas deste projeto aparecem aqui."));
    const n=tasks.filter(t=>t.queued&&boardSelected.has(t.id)).length;
    $("projectBoardLaunch").textContent="Disparar lote ("+n+")";
    $("projectBoardLaunch").disabled=!n||n>6||!p.workspaceConnected||Boolean(p.archived)||!boardData.model;
    $("projectBoardModel").textContent=boardData.model?boardData.model.provider+" · "+boardData.model.model+" · "+boardData.model.effort:"Modelo não confirmado";

  }
  function updateNavButtons(){
    $("shellHistoryBack").disabled=navIndex<=0;$("shellHistoryNext").disabled=navIndex<0||navIndex>=navHistory.length-1;
  }
  function rememberNav(){
    if(!navReplay){
      const entry=pageOpen?{kind:"project",id:detail===undefined?null:detail,directory:detail===undefined}:
        currentSession()?{kind:"session",id:currentSession()}:null;
      if(entry&&JSON.stringify(navHistory[navIndex])!==JSON.stringify(entry)){
        navHistory.splice(navIndex+1);navHistory.push(entry);if(navHistory.length>50)navHistory.shift();navIndex=navHistory.length-1;
      }
    }
    updateNavButtons();
  }
  async function moveNav(delta){
    if(navReplay)return;
    const next=navIndex+delta,entry=navHistory[next];
    if(!entry)return;
    if(entry.kind==="session"&&!sessions().some(s=>s.id===entry.id))return;
    navReplay=true;try{
      if(entry.kind==="session")await openThread(entry.id);
      else if(entry.directory)await openDirectory();
      else await openProject(entry.id);
      navIndex=next;
    }finally{navReplay=false;updateNavButtons();}
  }
  function bindResize(){
    const layout=main?.parentElement,sidebar=$("shellSidebar"),board=$("projectBoard");
    let drag=null;
    const update=(kind,clientX)=>{
      if(!layout?.style||!main?.style)return;
      const total=layout.getBoundingClientRect().width,mainRect=main.getBoundingClientRect();
      if(kind==="sidebar"){
        const width=Math.round(Math.max(220,Math.min(total*.42,clientX-layout.getBoundingClientRect().left)));
        layout.style.setProperty("--shell-nav-width",width+"px");
      }else{
        const width=Math.round(Math.max(315,Math.min(mainRect.width*.66,mainRect.right-clientX)));
        boardWide=false;main.classList.remove("projectBoardWide");main.style.setProperty("--project-board-width",width+"px");
        $("projectBoardExpand").setAttribute("aria-pressed","false");
      }
    };
    for(const [element,kind] of [[$("shellSidebarResize"),"sidebar"],[$("projectBoardResize"),"board"]]){
      element.onpointerdown=event=>{
        if(event.button!==0||!layout?.style)return;
        drag={kind};element.setPointerCapture?.(event.pointerId);event.preventDefault();layout.classList.add("shellDragging");
      };
      element.onkeydown=event=>{
        if(!["ArrowLeft","ArrowRight"].includes(event.key)||!layout?.style)return;
        const side=kind==="sidebar"?sidebar.getBoundingClientRect().right:board.getBoundingClientRect().left;
        update(kind,side+(event.key==="ArrowRight"?24:-24));event.preventDefault();
      };
    }
    doc.addEventListener("pointermove",event=>{if(drag)update(drag.kind,event.clientX);});
    const stop=()=>{drag=null;layout?.classList.remove("shellDragging");};
    doc.addEventListener("pointerup",stop);doc.addEventListener("pointercancel",stop);
  }
  function render() { renderSidebar(); renderContext(); renderPage(); renderBoard(); rememberNav(); refreshBoard().catch(()=>{}); }
  if($("projectBoard")){
    $("projectBoardToggle").onclick=()=>{boardClosed=!boardClosed;boardNext=0;render();};
    $("projectBoardClose").onclick=()=>{boardClosed=true;render();};
    $("projectBoardNavToggle").onclick=()=>{boardNavOpen=true;renderBoard();};
    $("shellSidebarClose").onclick=()=>{boardNavOpen=false;renderBoard();};
    $("shellSearchBtn").onclick=()=>{const wrap=$("shellSearchWrap");wrap.hidden=!wrap.hidden;$("shellSearchBtn").setAttribute("aria-expanded",String(!wrap.hidden));if(wrap.hidden){$("sessionSearch").value="";renderSidebar();}else $("sessionSearch").focus();};
    $("shellHistoryBack").onclick=()=>safeCall(()=>moveNav(-1));$("shellHistoryNext").onclick=()=>safeCall(()=>moveNav(1));
    $("projectLibraryBtn").onclick=()=>{if(!currentProjectId()||!find(currentProjectId()))return;boardClosed=false;boardTab="artifacts";render();refreshBoard(true).catch(()=>{});};
    $("projectBoardFilter").onclick=()=>{boardFilterActive=!boardFilterActive;renderBoard();};
    bindResize();
    $("projectBoardExpand").onclick=()=>{boardWide=!boardWide;renderBoard();};
    $("projectFocusSettings").onclick=()=>$("settingsBtn")?.click();
    $("projectBoardThreadsTab").onclick=()=>{boardTab="threads";renderBoard();};
    $("projectBoardContextTab").onclick=()=>{boardTab="context";renderBoard();};
    $("projectBoardSearch").oninput=renderBoard;
    $("projectBoardAdd").onclick=()=>safeCall(addBoardTask);
    $("projectTaskEditor").onsubmit=submitBoardTask;
    $("projectTaskCancel").onclick=()=>{closeTaskEditor();$("projectBoardAdd").focus();};
    $("projectBoardLaunch").onclick=()=>dispatchBoard().catch(e=>{boardError=e.message;renderBoard();});
  }
  $("projectsBack").onclick=showChat;
  $("projectEditorClose").onclick=closeEditor; $("projectEditorCancel").onclick=closeEditor; $("projectEditorForm").onsubmit=submitEditor;
  $("projectMoveClose").onclick=closeMove; $("projectMoveCancel").onclick=closeMove; $("projectMoveForm").onsubmit=submitMove;
  doc.addEventListener("keydown",event=>{if(event.key!=="Escape")return;if(!$("projectEditor").hidden){event.preventDefault();closeEditor();}else if(!$("projectMoveModal").hidden){event.preventDefault();closeMove();}else if(taskEditorProject&&!$("projectTaskEditor").hidden){event.preventDefault();closeTaskEditor();$("projectBoardAdd").focus();}});
  return { render, refresh, openDirectory, openProject, openCoordinator, showChat:()=>{navigationIntent++;showChat();}, showEditor, showMove, newThread, find, isOpen:()=>pageOpen, projectIds:()=>items.map(p=>p.id) };
}
