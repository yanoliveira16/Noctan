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
  function render(next,{force=false}={}){
    state={...state,...next};
    const candidate=String(state.availableVersion||"");
    const valid=newerVersion(candidate,state.currentVersion);
    const available=valid&&["available","downloading","downloaded"].includes(state.status);
    if(!available){
      if(state.status==="error"&&!panel.hidden){message.textContent="Não foi possível concluir a atualização. Verifique novamente pelo menu.";install.disabled=true;}
      else if(state.status==="current"||state.status==="dev"||!valid)close();
      return;
    }
    if(force)manualVersion=candidate;
    if(force||candidate===manualVersion||candidate!==dismissed){
      visibleVersion=candidate;
      panel.hidden=false;
      version.textContent="Versão "+candidate;
      if(state.status==="downloaded")message.textContent="Pronta para instalar. O Noctan será reiniciado quando você confirmar.";
      else if(state.status==="downloading")message.textContent="Baixando atualização… "+Math.max(0,Math.min(100,Math.round(Number(state.percent)||0)))+"%";
      else message.textContent="Baixando a nova versão em segundo plano…";
      install.disabled=busy||restarting||state.status!=="downloaded";
    } else close();
  }
  later.onclick=()=>{if(!busy&&!restarting)close(true);};
  install.onclick=async()=>{
    if(busy||restarting||panel.hidden||install.disabled||state.status!=="downloaded")return;
    const expected=visibleVersion;
    busy=true;install.disabled=true;later.disabled=true;
    try{
      if(!await canInstall()){
        message.textContent="Ainda há tarefas em execução ou não foi possível verificar. Atualize quando estiverem concluídas.";
        return;
      }
      const latest=await updater.getStatus();
      if(latest.status!=="downloaded"||latest.availableVersion!==expected||!newerVersion(latest.availableVersion,latest.currentVersion)){
        render(latest,{force:true});
        return;
      }
      const result=await updater.installNow();
      if(!result?.ok)message.textContent="A instalação não foi iniciada. Tente novamente.";
      else {restarting=true;message.textContent="Reiniciando para atualizar…";}
    }catch{message.textContent="Não foi possível iniciar a instalação. Tente novamente.";}
    finally{busy=false;later.disabled=restarting;install.disabled=restarting||state.status!=="downloaded";}
  };
  return {render,close,deferFromOtherWindow(value){dismissed=String(value||"");if(visibleVersion===dismissed){manualVersion="";close();}}};
}
