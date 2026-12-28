/* Mobile project directory and coordinator board. The Android APK owns this
   local asset; every displayed project/thread/status is an authenticated PC API
   response. No fabricated jobs, no auto dispatch and no local context cache. */
(function(global){
"use strict";
const idPattern=/^[A-Za-z0-9-]{1,100}$/;
const validId=id=>typeof id==="string"&&idPattern.test(id);
const labelStatus=t=>t.billingBlocked?"Limite atingido":t.interrupted?"Interrompida":t.preparing?"Iniciando":t.queued?"Aguardando autorização":({running:"Rodando",waiting:"Aguardando",completed:"Concluída",idle:"Parada"})[t.status]||"Sem status";
const labelPR=pr=>pr.state==="MERGED"?"Mesclado":pr.state==="CLOSED"?"Fechado":pr.state==="OPEN"?(pr.isDraft?"Rascunho":"Aberto"):"Não conferido";
function replySelector(message,index,session) {
  if(!validId(session?.id)||!Number.isInteger(index)||index<0||!["user","assistant"].includes(message?.role)||
     message.kind||typeof message.at!=="string"||!message.at||typeof message.text!=="string"||
     (session.projectAssignedAt&&message.at<session.projectAssignedAt))return null;
  return {sessionId:session.id,projectId:session.projectId||null,index,at:message.at,role:message.role,editedAt:message.editedAt||null};
}
function replyMatchesSession(ref,session){return Boolean(ref&&session&&ref.sessionId===session.id&&ref.projectId===(session.projectId||null)&&typeof ref.at==="string"&&(!session.projectAssignedAt||ref.at>=session.projectAssignedAt));}
function horizontalReply(dx,dy){return dx>=54&&Math.abs(dx)>1.6*Math.abs(dy);}
function mountReplyGesture(element,onReply){
  let start=null;
  const clear=()=>{start=null;element.style.transform="";};
  element.addEventListener("pointerdown",e=>{
    if(e.pointerType!=="touch"||!e.isPrimary||e.target.closest("a,button,pre,code,input,textarea,img")||global.getSelection?.()?.toString())return;
    start={id:e.pointerId,x:e.clientX,y:e.clientY};
  },{passive:true});
  element.addEventListener("pointermove",e=>{
    if(start?.id!==e.pointerId)return;
    const dx=e.clientX-start.x,dy=e.clientY-start.y;
    if(Math.abs(dy)>24&&Math.abs(dy)*1.2>Math.abs(dx)){clear();return;}
    if(dx>12&&Math.abs(dx)>1.6*Math.abs(dy))element.style.transform="translateX("+Math.min(36,dx/2)+"px)";
  },{passive:true});
  element.addEventListener("pointerup",e=>{
    if(start?.id!==e.pointerId)return;
    const dx=e.clientX-start.x,dy=e.clientY-start.y;clear();if(horizontalReply(dx,dy))onReply();
  },{passive:true});
  element.addEventListener("pointercancel",clear,{passive:true});
  element.addEventListener("pointerleave",clear,{passive:true});
}
function createProjects({doc,api,isBusy,newThread,openThread,sessionSummary,refreshSessions,closeSidebar,downloadArtifact,openPr,confirmAction=msg=>global.confirm(msg)}){
  const $=id=>doc.getElementById(id), panel=$("mobileProjects"),root=$("mobileProjectContent"),title=$("mobileProjectTitle");
  let listSequence=0,items=[],selected=null,tab="threads",board=null,seq=0,loaded=false,available=false,error="",busy=false,nextRefresh=0,boardSig="",proposal={name:"",prompt:""};
  const chosen=new Set();let connectionGeneration=0;const currentConnection=g=>g===connectionGeneration;
  function assertGeneration(g){if(!currentConnection(g)){const error=Error("Conexão mudou; resposta anterior descartada.");error.staleConnection=true;throw error;}}
  const find=id=>items.find(p=>p.id===id);
  const make=(tag,text,cls="")=>{const n=doc.createElement(tag);if(text!==undefined)n.textContent=String(text);if(cls)n.className=cls;return n;};
  const button=(text,fn,cls="projectAction")=>{const b=make("button",text,cls);b.type="button";b.onclick=fn;return b;};
  const notice=text=>make("p",text,"mobileProjectNotice");
  const call=async(path,method="GET",body)=>{const generation=connectionGeneration;try{const value=await (await api(path,{method,...(method!=="GET"?{body:JSON.stringify(body)}:{})})).json();assertGeneration(generation);return value;}catch(error){assertGeneration(generation);throw error;}};
  const route=(id,suffix="")=>{if(!validId(id))throw Error("Projeto inválido.");return "/api/projects/"+encodeURIComponent(id)+suffix;};
  async function refreshList(){
    const n=++listSequence;
    try{const list=await call("/api/projects");if(n!==listSequence)return items;if(!Array.isArray(list))throw Error("Resposta inválida.");items=list.filter(p=>validId(p.id)&&typeof p.name==="string");loaded=available=true;}
    catch(e){if(n===listSequence){loaded=true;available=false;items=[];error="Projetos indisponíveis. Atualize também o Noctan do PC.";}}
    return items;
  }
  function reset(){connectionGeneration++;seq++;listSequence++;const editor=$("mobileProjectEditor");if(editor?.open)editor.close();items=[];selected=null;board=null;boardSig="";chosen.clear();proposal={name:"",prompt:""};available=loaded=false;busy=false;error="";panel.hidden=true;root.replaceChildren();}
  function getList(){return items.slice();}
  function folderInfo(p){return p.workspaceConnected?"Pasta própria conectada":p.workspace?"Pasta indisponível no PC":"Sem pasta própria · configure no PC";}
  function setTab(value){tab=value;render();}
  async function showDirectory(){
    if(isBusy())throw Error("Aguarde o envio desta conversa para trocar de projeto.");
    closeSidebar();selected=null;board=null;chosen.clear();seq++;panel.hidden=false;error="";render();
    const generation=connectionGeneration;await refreshList();if(currentConnection(generation)&&!selected&&!panel.hidden)render();
  }
  async function showProject(id){
    if(isBusy())throw Error("Aguarde o envio desta conversa para trocar de projeto.");
    if(!validId(id))throw Error("Projeto inválido.");
    selected=id;tab="threads";board=null;boardSig="";proposal={name:"",prompt:""};chosen.clear();panel.hidden=false;closeSidebar();error="";render();
    await refreshBoard(true);
  }
  async function refreshBoard(force=false){
    if(panel.hidden||!selected||busy||!force&&Date.now()<nextRefresh)return;
    const id=selected,n=++seq;nextRefresh=Date.now()+4000;
    try{
      const [p,b]=await Promise.all([call(route(id)),call(route(id,"/board"))]);
      if(n!==seq||selected!==id||panel.hidden)return;
      if(p?.id!==id||b?.projectId!==id||!Array.isArray(b.threads))throw Error("Projeto não corresponde.");
      const i=items.findIndex(x=>x.id===id);if(i<0)items.push(p);else items[i]=p;
      const signature=JSON.stringify([p,b]);
      board=b;available=true;error="";
      const pending=new Set(b.threads.filter(t=>t.queued&&!t.preparing).map(t=>t.id));for(const x of chosen)if(!pending.has(x))chosen.delete(x);
      if(signature!==boardSig){boardSig=signature;render();}
    }catch(e){if(n===seq&&selected===id){board=null;error=e.message||"Não foi possível conferir o quadro.";render();}}
  }
  function close(){seq++;panel.hidden=true;}
  async function safe(fn){
    if(busy)return;
    const generation=connectionGeneration;busy=true;error="";try{await fn();}
    catch(e){if(currentConnection(generation))error=e.message||"Não foi possível concluir.";}finally{if(currentConnection(generation)){busy=false;if(!panel.hidden)render();}}
  }
  async function coordinator(id){
    const generation=connectionGeneration,r=await call(route(id,"/coordinator"),"POST",{});
    assertGeneration(generation);if(r.projectId!==id||!validId(r.sessionId)||r.sessionId!=="project-coordinator-"+id)throw Error("Coordenador inválido.");
    await refreshSessions();assertGeneration(generation);await openThread(r.sessionId,id);if(currentConnection(generation))close();
  }
  async function dispatch(p){
    const generation=connectionGeneration;
    if(!board||board.projectId!==p.id||!p.workspaceConnected||p.archived||!chosen.size||!board.model)return;
    const ids=[...chosen];const pending=board.threads.filter(t=>ids.includes(t.id)&&t.queued&&!t.preparing);
    if(pending.length!==ids.length)throw Error("O lote mudou. Atualize o quadro.");
    const m=board.model,model={provider:m.provider,model:m.model,effort:m.effort};
    if(!confirmAction("Disparar "+ids.length+" tarefa(s) no projeto "+p.name+" com "+model.provider+" / "+model.model+" / "+model.effort+"? Usa o limite do provedor configurado."))return;
    const r=await call(route(p.id,"/dispatch"),"POST",{ids,model,resumeOnRestart:false});
    assertGeneration(generation);if(r.projectId!==p.id||!Array.isArray(r.accepted)||r.accepted.some(id=>!ids.includes(id)))throw Error("Resposta de lote inválida.");
    chosen.clear();await refreshSessions();assertGeneration(generation);board=null;boardSig="";
    // Refresh after busy clears: never synthesize 'running' from accepted.
    nextRefresh=0;setTimeout(()=>{if(currentConnection(generation))refreshBoard(true);},0);
  }
  async function propose(p){
    const generation=connectionGeneration;
    const name=$("mobileTaskTitle").value.trim(),prompt=$("mobileTaskPrompt").value.trim();
    if(!name||!prompt)return;
    await call(route(p.id,"/proposals"),"POST",{tasks:[{title:name,prompt}]});assertGeneration(generation);proposal={name:"",prompt:""};board=null;boardSig="";
    nextRefresh=0;setTimeout(()=>{if(currentConnection(generation))refreshBoard(true);},0);
  }
  async function saveProject(p,fields){
    const generation=connectionGeneration;
    if(p)await call(route(p.id),"PATCH",fields);else await call("/api/projects","POST",fields);
    assertGeneration(generation);await refreshList();assertGeneration(generation);if(p){board=null;boardSig="";nextRefresh=0;setTimeout(()=>{if(currentConnection(generation))refreshBoard(true);},0);}
    else{selected=null;board=null;tab="threads";}
  }
  function showEditor(p){
    const generation=connectionGeneration,dialog=$("mobileProjectEditor");$("mp_save").disabled=false;$("mobileProjectEditorTitle").textContent=p?"Editar projeto":"Novo projeto";
    for(const key of ["name","description","repo","instructions","context"])$("mp_"+key).value=p?.[key]||"";
    $("mp_shareThreadContext").checked=Boolean(p?.shareThreadContext);
    $("mp_workspace").textContent=p?.workspace||"Defina/conecte a pasta no Noctan do PC.";
    $("mp_archivedRow").hidden=!p; $("mp_archived").checked=Boolean(p?.archived);
    $("mp_error").textContent="";
    $("mobileProjectEditorForm").onsubmit=async e=>{e.preventDefault();if(!currentConnection(generation))return;const fields={};for(const key of ["name","description","repo","instructions","context"])fields[key]=$("mp_"+key).value;fields.shareThreadContext=$("mp_shareThreadContext").checked;
      if(p){fields.archived=$("mp_archived").checked;if(fields.archived!==Boolean(p.archived)&&!confirmAction(fields.archived?"Arquivar este projeto? As conversas continuam salvas.":"Reativar este projeto?"))return;}
      $("mp_save").disabled=true;try{await saveProject(p,fields);assertGeneration(generation);dialog.close();render();}catch(err){if(currentConnection(generation))$("mp_error").textContent=err.message||"Não foi possível salvar.";}finally{if(currentConnection(generation))$("mp_save").disabled=false;}};
    dialog.showModal();
  }
  function safePr(pr,p){
    const repo=String(p.repo||"").replace(/^https:\/\/github\.com\//i,"").replace(/\/$/,"").replace(/\.git$/i,"").toLowerCase();
    const m=/^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]{0,9})$/.exec(pr?.url||"");
    return m&&m[1].toLowerCase()===repo&&String(pr.number)===m[2];
  }
  function render(){
    root.replaceChildren();const p=find(selected);title.textContent=p?.name||"Projetos";
    if(error)root.append(notice(error));
    if(!selected){
      root.append(make("div","Seu workspace, agora no celular.","mobileProjectEyebrow"),
        make("h2","Seus projetos"),make("p","Conversas, tarefas e resultados ficam no computador e separados por projeto."));
      if(loaded&&available)root.append(button("+ Criar projeto",()=>showEditor(null),"projectPrimary"));
      if(!loaded)root.append(notice("Carregando projetos…"));
      for(const item of items.filter(x=>!x.archived)){
        const card=button("",()=>showProject(item.id).catch(e=>{error=e.message;render();}),"mobileProjectCard");
        card.append(make("strong",item.name),make("small",item.description||item.repo||"Sem descrição"),make("span",folderInfo(item),"projectFolderLabel"));
        root.append(card);
      }
      if(items.some(x=>x.archived)){
        const archived=make("details");archived.append(make("summary","Arquivados"));
        for(const item of items.filter(x=>x.archived))archived.append(button(item.name,()=>showProject(item.id),"mobileProjectCard"));
        root.append(archived);
      }
      return;
    }
    if(!p||!board){root.append(notice("Carregando quadro real do projeto…"),button("Atualizar",()=>refreshBoard(true)));return;}
    root.append(make("p",p.description||"Projeto sem descrição"),make("div",folderInfo(p),"projectFolderLabel"));
    const actions=make("div",undefined,"mobileProjectActions");
    actions.append(button("Nova conversa",()=>{if(p.archived)return;newThread(p.id);close();},"projectPrimary"));
    actions.lastChild.disabled=p.archived;
    actions.append(button(board.coordinatorId?"Abrir coordenador":"Criar coordenador",()=>safe(()=>coordinator(p.id))));
    actions.lastChild.disabled=p.archived||busy;
    actions.append(button("Editar",()=>showEditor(p)));
    root.append(actions);
    const tabs=make("nav",undefined,"mobileProjectTabs");
    for(const [key,label] of [["threads","Conversas"],["tasks","Tarefas"],["artifacts","Artefatos"],["prs","PRs"],["context","Contexto"]]){
      const b=button(label,()=>setTab(key),tab===key?"selected":"");b.setAttribute("aria-pressed",String(tab===key));tabs.append(b);
    }
    root.append(tabs);
    if(tab==="threads"||tab==="tasks"){
      const threads=board.threads.filter(t=>tab==="threads"||t.role==="worker");
      const counts=make("div",undefined,"mobileProjectCounts");
      for(const [label,n] of [["Rodando",threads.filter(t=>t.active||t.preparing).length],["Aguardando",threads.filter(t=>t.queued||t.status==="waiting").length],["Concluídas",threads.filter(t=>t.status==="completed").length]])counts.append(make("span",label+" "+n));
      root.append(counts);
      if(board.limit?.blocked)root.append(notice(board.limit.blocked+" conversa(s) bloqueada(s) pelo limite registrado. Retorno não informado."));
      for(const t of threads){
        if(!validId(t.id))continue;
        const tile=make("div",undefined,"mobileProjectThread");
        const open=button(t.title||"Conversa",()=>safe(async()=>{const generation=connectionGeneration;await openThread(t.id,p.id);if(currentConnection(generation))close();}),"projectThreadTitle");
        tile.append(open,make("small",labelStatus(t),"projectStatus"));
        if(t.launchError)tile.append(notice(t.launchError));
        if(tab==="tasks"&&t.queued&&typeof t.pendingPrompt==="string"){
          const detail=make("details");detail.append(make("summary","Revisar tarefa"),make("pre",t.pendingPrompt));tile.append(detail);
          const box=make("input");box.type="checkbox";box.checked=chosen.has(t.id);box.disabled=!p.workspaceConnected||p.archived||busy;
          box.onchange=()=>{if(box.checked){if(chosen.size>=6){box.checked=false;return;}chosen.add(t.id);}else chosen.delete(t.id);render();};
          const label=make("label");label.append(box,make("span","Selecionar para disparar"));tile.append(label);
        }
        root.append(tile);
      }
      if(!threads.length)root.append(notice("Nenhuma conversa registrada."));
      if(tab==="tasks"){
        if(!p.workspaceConnected)root.append(notice("Conecte a pasta própria deste projeto no computador antes de disparar um lote."));
        if(board.model)root.append(make("small","Modelo do lote: "+board.model.provider+" / "+board.model.model+" / "+board.model.effort));
        const launch=button("Disparar "+chosen.size+" tarefa(s)",()=>safe(()=>dispatch(p)),"projectPrimary");launch.disabled=!chosen.size||!p.workspaceConnected||p.archived||busy;root.append(launch);
        if(board.coordinatorId&&!p.archived&&p.workspaceConnected){
          const form=make("div",undefined,"mobileProjectProposal"),name=make("input"),prompt=make("textarea");
          name.id="mobileTaskTitle";name.maxLength=120;name.placeholder="Título da proposta";prompt.id="mobileTaskPrompt";prompt.maxLength=40000;prompt.rows=3;prompt.placeholder="Instruções da tarefa";
          name.value=proposal.name;prompt.value=proposal.prompt;name.oninput=()=>proposal.name=name.value;prompt.oninput=()=>proposal.prompt=prompt.value;
          form.append(make("h3","Nova proposta"),name,prompt,button("Adicionar proposta",()=>safe(()=>propose(p))));root.append(form);
        }
      }
    }else if(tab==="artifacts"){
      for(const a of Array.isArray(board.artifacts)?board.artifacts:[]){
        if(!/^[A-Za-z0-9._-]{1,250}$/.test(a.name)||a.name==="."||a.name===".."||a.url!=="/api/attachments/"+encodeURIComponent(a.name))continue;
        root.append(button(a.name,()=>safe(()=>downloadArtifact(a.name,a.url)),"mobileProjectCard"));
      }
      if(!board.artifacts?.length)root.append(notice("Nenhum artefato registrado."));
    }else if(tab==="prs"){
      for(const pr of Array.isArray(board.pullRequests)?board.pullRequests:[]){
        if(!safePr(pr,p))continue;
        const card=make("div",undefined,"mobileProjectThread");
        card.append(button("PR #"+pr.number,()=>openPr(pr.url),"projectThreadTitle"),make("span",labelPR(pr),"projectStatus"));
        if(pr.checkedAt)card.append(make("small","Conferido "+new Date(pr.checkedAt).toLocaleString("pt-BR")));
        root.append(card);
      }
      if(!board.pullRequests?.length)root.append(notice("Nenhum PR citado nas conversas deste projeto."));
    }else{
      root.append(make("h3","Conexão"),make("p",p.repo||"Sem repositório"),make("p",p.workspace||"Configure a pasta própria no computador."),
        make("h3","Instruções"),make("pre",p.instructions||"Sem instruções"),make("h3","Contexto compartilhado"),
        make("pre",p.context||"Sem contexto"),notice(p.shareThreadContext?"Compartilha apenas trechos recentes de conversas deste projeto.":"Não compartilha contexto entre conversas."),
        button("Editar contexto",()=>showEditor(p)));
    }
  }
  $("mobileProjectBack").onclick=()=>selected?showDirectory():close();
  $("mobileProjectsClose").onclick=close;
  $("mp_cancel").onclick=()=>$("mobileProjectEditor").close();
  return {showDirectory,showProject,close,reset,refreshList,refreshBoard,getList,find,isOpen:()=>!panel.hidden,available:()=>available,render};
}
global.NoctanMobileProjects={createProjects,replySelector,replyMatchesSession,mountReplyGesture,horizontalReply,labelStatus,labelPR};
})(globalThis);

