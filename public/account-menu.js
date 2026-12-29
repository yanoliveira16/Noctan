// The profile is a local display preference. It is not an API account/plan.
const PROFILE_NAME_KEY = "noctan.localProfileName";
const DEFERRED_UPDATE_KEY = "noctan.deferredVersion";
const cleanName = value => String(value || "").trim().slice(0,48);
function readStorage(storage,key) { try {return storage?.getItem(key)||"";} catch{return "";} }
function writeStorage(storage,key,value) { try {storage?.setItem(key,value);} catch{} }

export function mountProfileName({doc=document,storage=localStorage}={}) {
  const name=doc.getElementById("profileDisplayName"),avatar=doc.getElementById("profileAvatar"),field=doc.getElementById("profileNameField"),save=doc.getElementById("profileNameSave");
  if(!name||!avatar||!field||!save)return;
  const fallback=cleanName(name.textContent)||"Meu perfil";
  const paint=value=>{
    name.textContent=cleanName(value)||fallback;
    avatar.textContent=[...name.textContent][0]?.toLocaleUpperCase("pt-BR")||"?";
    field.value=name.textContent;
  };
  paint(readStorage(storage,PROFILE_NAME_KEY));
  const commit=()=>{const value=cleanName(field.value)||fallback;writeStorage(storage,PROFILE_NAME_KEY,value);paint(value);};
  save.onclick=commit;
  field.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();commit();}});
}

export function newerVersion(candidate,current) {
  const n=value=>String(value||"").trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/)?.slice(1).map(Number);
  const next=n(candidate),old=n(current);
  if(!next||!old)return false;
  for(let i=0;i<3;i++)if(next[i]!==old[i])return next[i]>old[i];
  return false;
}

// Read-only status is supplied by the real updater. Every install goes through
// the user action, an active-run check, and a fresh same-version status check.
export function createUpdateNotice({doc=document,storage=localStorage,updater,canInstall=async()=>true}={}) {
  const $=id=>doc.getElementById(id);
  const panel=$("updateNotice"),version=$("updateNoticeVersion"),message=$("updateNoticeStatus"),install=$("updateNoticeInstall"),later=$("updateNoticeLater");
  if(!panel||!version||!message||!install||!later)return null;
  let state={},dismissed=readStorage(storage,DEFERRED_UPDATE_KEY),visibleVersion="",manualVersion="",busy=false,restarting=false;
  function close(defer=false){
    if(defer&&visibleVersion){dismissed=visibleVersion;manualVersion="";writeStorage(storage,DEFERRED_UPDATE_KEY,dismissed);}
    panel.hidden=true;
  }
  const blockMessage=reason=>reason==="busy"?"Atualização baixada. Ainda há tarefas em execução. O botão será liberado quando terminarem.":reason==="voice"?"Atualização baixada. Finalize o ditado para atualizar.":reason==="installing"?"Instalação já iniciada em outra janela.":reason==="verifying"?"Aguardando confirmação de que o Noctan está livre.":"";
  function paint(text,blocked=false) {
    message.textContent=text;
    message.className=blocked?"updateNoticeBlocked":"";
  }
  function render(next,{force=false}={}){
    state={...state,...next};
    if(state.status==="installing"){
      panel.hidden=false;restarting=true;install.disabled=true;later.disabled=true;
      install.textContent="Reiniciando…";paint("Reiniciando para atualizar…");return;
    }
    if(restarting&&state.status==="downloaded"){restarting=false;later.disabled=false;}
    const candidate=String(state.availableVersion||"");
    const valid=newerVersion(candidate,state.currentVersion);
    const available=valid&&["available","downloading","downloaded"].includes(state.status);
    if(!available){
      if(state.status==="error"&&!panel.hidden){paint("Não foi possível concluir a atualização. Verifique novamente pelo menu.",true);install.disabled=true;}
      else if(state.status==="current"||state.status==="dev"||!valid)close();
      return;
    }
    if(force)manualVersion=candidate;
    if(force||candidate===manualVersion||candidate!==dismissed){
      visibleVersion=candidate;
      panel.hidden=false;
      version.textContent="Versão "+candidate;
      const blocked=state.status==="downloaded"?blockMessage(state.installBlockedReason):"";
      if(blocked)paint(blocked,true);
      else if(state.status==="downloaded")paint(state.installError?"Não foi possível iniciar a instalação. Tente novamente.":"Pronta para instalar. O Noctan será reiniciado quando você confirmar.",Boolean(state.installError));
      else if(state.status==="downloading")paint("Baixando atualização… "+Math.max(0,Math.min(100,Math.round(Number(state.percent)||0)))+"%");
      else paint("Baixando a nova versão em segundo plano…");
      install.textContent=blocked?(state.installBlockedReason==="voice"?"Aguardando ditado":state.installBlockedReason==="verifying"?"Verificando…":"Aguardando tarefa"):"Atualizar agora";
      install.disabled=busy||restarting||state.status!=="downloaded"||Boolean(blocked);
    } else close();
  }
  later.onclick=()=>{if(!busy&&!restarting)close(true);};
  install.onclick=async()=>{
    if(busy||restarting||panel.hidden||install.disabled||state.status!=="downloaded")return;
    const expected=visibleVersion;
    busy=true;install.disabled=true;later.disabled=true;
    paint("Verificando se o Noctan está livre…");
    try{
      if(!await canInstall()){
        paint("Ainda há tarefas em execução ou não foi possível verificar. Atualize quando estiverem concluídas.",true);
        return;
      }
      const latest=await updater.getStatus();
      if(latest.status!=="downloaded"||latest.availableVersion!==expected||!newerVersion(latest.availableVersion,latest.currentVersion)||latest.installBlockedReason){
        render(latest,{force:true});
        return;
      }
      const result=await updater.installNow(expected);
      if(!result?.ok){
        if(result?.status&&typeof result.status==="object")render(result.status,{force:true});
        const blocked=blockMessage(result?.reason);
        paint(blocked||"A instalação não foi iniciada. Tente novamente.",true);
      }else {restarting=true;install.textContent="Reiniciando…";paint("Reiniciando para atualizar…");}
    }catch{paint("Não foi possível iniciar a instalação. Tente novamente.",true);}
    finally{busy=false;later.disabled=restarting;install.disabled=restarting||state.status!=="downloaded"||Boolean(blockMessage(state.installBlockedReason));}
  };
  return {render,close,deferFromOtherWindow(value){dismissed=String(value||"");if(visibleVersion===dismissed){manualVersion="";close();}}};
}
