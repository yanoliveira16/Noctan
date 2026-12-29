const BASE = '/api/connectors/agent-relay';
const LABELS = {
  disconnected: ['Desconectado', 'Conecte sua conta Agent Relay para trocar mensagens com os agentes do workspace que você escolher.'],
  connecting: ['Conectando', 'Conclua a autorização no navegador. O Noctan verifica o status enquanto esta tela está aberta.'],
  connected: ['Conectado', 'Você pode pedir ao Noctan para listar agentes, consultar a caixa de entrada e enviar mensagens pelo Agent Relay.'],
  error: ['Erro', 'Não foi possível confirmar a conexão. Atualize o status ou tente conectar novamente.'],
  unknown: ['Verificando', 'Aguarde a consulta ao serviço local.'],
};
// Only known structured codes are rendered. Never display server-supplied
// message/error text: an OAuth failure may accidentally contain credentials.
const INBOX_REVOKE_WARNING='Recepção interrompida; não foi possível salvar a desativação. Após reiniciar, nenhuma rota será retomada sem confirmação.';
const INBOX_RECONFIRM='Confirme novamente cada rota para receber recados; não é preciso repetir o nonce.';
const WARNINGS = {
  'revocation-warning': 'O Noctan removeu a conexão local, mas o Agent Relay não confirmou a revogação. Revogue a conexão antiga nas configurações da sua conta Agent Relay.',
  'local-delete-failed': 'Não foi possível remover a credencial local do Agent Relay. Tente desconectar novamente antes de iniciar outra conexão.',
};
function warningCode(data) {
  return Object.hasOwn(WARNINGS, data?.code) ? data.code : null;
}

export function connectorStatus(data) {
  const status = data?.status ?? data?.state;
  return Object.hasOwn(LABELS, status) && status !== 'unknown' ? status : 'error';
}

// Only the official HTTPS authorization origin may leave the app. It must
// never navigate the Noctan window itself or show a credential in the UI.
export function officialAuthorizationUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://agentrelay.com' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function createConnectorsView({ doc = document, requestFetch = fetch,
  openExternal = (url) => window.open(url, '_blank', 'noopener,noreferrer'),
  schedule = setInterval, unschedule = clearInterval } = {}) {
  const $ = (id) => doc.getElementById(id);
  const panel = $('connectorsModal');
  if (!panel) return null;
  const open = $('connectorsBtn'), close = $('closeConnectors');
  const refreshButton = $('relayRefresh'), connectButton = $('relayConnect'), disconnectButton = $('relayDisconnect');
  const authorization = $('relayAuthorization'), badge = $('relayStatus'), details = $('relayDetails');
  const identityDetails=$('relayIdentity'), diagButton=$('relayDiagnostic'), diagOutput=$('relayDiagnosticOutput');
  const inboxPanel=$('relayInboxSettings'), inboxState=$('relayInboxState'), inboxProject=$('relayInboxProject');
  const inboxSender=$('relayInboxSender'),inboxSenderId=$('relayInboxSenderId'),inboxCalibration=$('relayInboxCalibration');
  const inboxMessage=$('relayInboxMessageId'),inboxDelivery=$('relayInboxDeliveryId'),inboxMarker=$('relayInboxMarker');
  const inboxAck=$('relayInboxAck'),inboxConsent=$('relayInboxConsent'),inboxRoutes=$('relayInboxRoutes');
  const inboxConfigure=$('relayInboxConfigure'),inboxDisable=$('relayInboxDisable');
  let inboxReady=false, inboxSuggestions=[], inboxSuggestionButtons=[];
  let identity=null;
  let timer = null, busy = false, version = 0, status = 'unknown', warning = null;
  function renderIdentity(data) {
    const valid=value=>typeof value==='string'&&value.length>0&&value.length<=512&&/^[A-Za-z0-9_.:@-]+$/.test(value);
    const next=data?.identityState==='verified'&&valid(data.agentName)&&valid(data.agentAddress)?data:null;
    if(!next||!identity||next.agentAddress!==identity.agentAddress||next.agentId!==identity.agentId||next.workspaceId!==identity.workspaceId){inboxSuggestions=[];inboxSuggestionButtons=[];}
    identity=next;
    if(identityDetails) {
      identityDetails.hidden=status!=='connected';
      identityDetails.textContent=identity
        ? 'Agente: '+identity.agentName+' · Endereço: '+identity.agentAddress+'. '+(identity.pollingActive?'Recepção por polling ativa.':'Recepção automática desligada.')
        : 'OAuth conectado; o registro do agente ainda não foi verificado. Sem recepção automática.';
    }
    if(diagButton){diagButton.hidden=!(status==='connected'&&identity?.inboxAvailable===true);diagButton.disabled=busy;}
    if(diagOutput){diagOutput.hidden=true;diagOutput.textContent='';}
    if(inboxPanel)inboxPanel.hidden=!(status==='connected'&&identity?.inboxAvailable===true);
  }
  function clearNonce(){
    for(const field of [inboxMessage,inboxDelivery,inboxMarker])if(field)field.value='';
    for(const field of [inboxAck,inboxConsent])if(field)field.checked=false;
  }
  function paintInbox(result){
    if(!inboxPanel||!result)return;
    inboxReady=result.proofReady===true;
    inboxCalibration.hidden=inboxReady;
    const words={'polling':'Recepção ativa (consulta a cada 60 segundos).','configured':'Autorizada; aguardando verificação.',
      'paused-error':'Recepção pausada; confira a configuração.','not-configured':'Não configurado. Faça o teste e autorize a rota.',
      'awaiting-reconfirm':INBOX_RECONFIRM,'revocation-save-failed':INBOX_REVOKE_WARNING};
    inboxState.textContent=words[result.state]||words['not-configured'];
    const selected=inboxProject.value;
    inboxProject.replaceChildren();
    for(const p of (Array.isArray(result.projects)?result.projects:[]).slice(0,100)){
      if(typeof p.id!=='string'||typeof p.name!=='string')continue;
      const option=doc.createElement('option');option.value=p.id;option.textContent=p.name;inboxProject.append(option);
    }
    if([...inboxProject.options].some(x=>x.value===selected))inboxProject.value=selected;
    const routes=Array.isArray(result.routes)?result.routes.filter(r=>r&&typeof r==='object'):[];
    const active=result.state==='awaiting-reconfirm'?[]:routes;
    if(result.state==='awaiting-reconfirm')inboxSuggestions=routes.slice(0,100);
    if(!inboxReady||result.state==='revocation-save-failed')inboxSuggestions=[];
    const suggestions=inboxSuggestions.filter(r=>!active.some(a=>a.senderId===r.senderId));
    inboxSuggestions=suggestions;
    const routeLabel=r=>{
      const p=[...inboxProject.options].find(o=>o.value===r.projectId);
      return String(r.senderName||r.senderId||'Agente').slice(0,128)+' → '+(p?.textContent||'Projeto indisponível');
    };
    inboxRoutes.replaceChildren();inboxSuggestionButtons=[];
    if(active.length&&result.state!=='awaiting-reconfirm'&&result.state!=='revocation-save-failed'){
      const text=doc.createElement('p');text.textContent='Rotas autorizadas nesta execução: '+active.slice(0,100).map(routeLabel).join(' · ');inboxRoutes.append(text);
    }
    for(const r of suggestions.slice(0,100)){
      const p=[...inboxProject.options].find(o=>o.value===r.projectId);
      if(!p||typeof r.senderId!=='string'||!r.senderId||typeof r.senderName!=='string'||!r.senderName)continue;
      const choose=doc.createElement('button');choose.type='button';choose.className='ghost';
      choose.textContent='Reconfirmar: '+routeLabel(r);
      choose.onclick=()=>{
        if(busy||panel.hidden)return;
        inboxProject.value=r.projectId;inboxSender.value=r.senderName;inboxSenderId.value=r.senderId;
        clearNonce();inboxConfigure.disabled=false;inboxConsent.focus();
      };
      inboxRoutes.append(choose);inboxSuggestionButtons.push(choose);
    }
    inboxConfigure.disabled=!inboxProject.value;
  }
  async function loadInbox(v){
    if(!inboxPanel||inboxPanel.hidden||!identity)return;
    const result=await api('inbox-settings');
    if(v===version&&!panel.hidden)paintInbox(result);
  }
  async function configureInbox(disable=false){
    if(!inboxPanel||(!disable&&busy)||panel.hidden||!identity)return;
    const payload=disable?{}:{projectId:inboxProject.value,senderName:inboxSender.value.trim(),
      senderId:inboxSenderId.value.trim(),userOptIn:inboxConsent.checked===true,
      ...(!inboxReady?{messageId:inboxMessage.value.trim(),deliveryId:inboxDelivery.value.trim(),
        marker:inboxMarker.value,authorizeNonceAck:inboxAck.checked===true}:{})};
    if(!disable&&(!payload.userOptIn||!payload.projectId||!payload.senderName||!payload.senderId||
      (!inboxReady&&(!payload.messageId||!payload.deliveryId||!payload.marker||!payload.authorizeNonceAck)))){
      inboxState.textContent=inboxReady?'Escolha o projeto, remetente e confirme explicitamente esta rota.':'Escolha o projeto, remetente e confirme as autorizações do teste e da rota.';return;
    }
    const v=++version;busy=true;inboxConfigure.disabled=true;inboxDisable.disabled=disable;
    connectButton.disabled=disconnectButton.disabled=refreshButton.disabled=true;
    try{
      const result=await api(disable?'inbox-disable':'inbox-configure','POST',payload);
      if(v!==version||panel.hidden)return;
      clearNonce();paintInbox(result);
    }catch(error){
      if(v===version&&!panel.hidden){
        if(disable&&error?.code==='relay-revocation-save-failed'){
          clearNonce();inboxReady=false;inboxSuggestions=[];inboxSuggestionButtons=[];inboxCalibration.hidden=false;inboxRoutes.replaceChildren();
          inboxState.textContent=INBOX_REVOKE_WARNING;
        }else if(disable)inboxState.textContent='Não foi possível confirmar a desativação. Atualize o status e tente novamente.';
        else inboxState.textContent='Recepção não configurada: confira a identidade, projeto, nonce e recibo. Se o ACK não foi confirmado, não repita o mesmo teste automaticamente.';
      }
    }finally{
      if(v===version){busy=false;inboxConfigure.disabled=inboxDisable.disabled=false;connectButton.disabled=disconnectButton.disabled=refreshButton.disabled=false;}
    }
  }
  const shapeKeys=new Set(("type properties required items additionalProperties enum agent agent_id agentId agent_name agentName address workspace workspace_id workspaceId recipient recipient_id recipientId recipient_agent_id sender sender_id senderId sender_agent_id from from_agent_id fromAgentId to to_agent_id delivery delivery_id deliveryId deliveries message message_id messageId messages content body text reply_to replyTo thread_id conversation_id channel channel_id kind status unread acknowledged acknowledge limit cursor next_cursor polling_active data result results events event_id eventId nextSteps trusted allowed reply_mode").split(" "));
  // Render only a bounded schema tree; never raw result strings/values.
  function shape(value,depth=0) {
    if(!value||!['null','array','object','string','number','boolean','undefined'].includes(value.type)||depth>5)return null;
    const out={type:value.type};
    if(Array.isArray(value.fields))out.fields=value.fields.slice(0,32)
      .filter(f=>shapeKeys.has(f?.key))
      .map(f=>({key:f.key,shape:shape(f.shape,depth+1)}));
    if(Array.isArray(value.samples))out.samples=value.samples.slice(0,3).map(v=>shape(v,depth+1));
    if(Number.isInteger(value.otherFields)&&value.otherFields>=0)out.otherFields=value.otherFields;
    return out;
  }
  async function diagnose() {
    if(busy||panel.hidden||status!=='connected'||identity?.inboxAvailable!==true)return;
    const v=++version;busy=true;
    if(diagButton)diagButton.disabled=true;
    connectButton.disabled=disconnectButton.disabled=refreshButton.disabled=true;
    try {
      const result=await api('inbox-diagnostic','POST');
      if(v!==version||panel.hidden)return;
      if(result.status!=='observed-shape-only'||result.acknowledged!==false)throw Error('unverified');
      if(diagOutput){diagOutput.hidden=false;diagOutput.textContent='Estrutura observada (sem valores, sem ACK):\n'+JSON.stringify({input:shape(result.input),output:shape(result.output)},null,2);}
    } catch {
      if(v===version&&!panel.hidden&&diagOutput){diagOutput.hidden=false;diagOutput.textContent='Não foi possível verificar a estrutura da caixa de entrada. Nenhuma recepção automática foi habilitada.';}
    } finally {
      if(v===version){busy=false;connectButton.disabled=disconnectButton.disabled=refreshButton.disabled=false;if(diagButton)diagButton.disabled=false;}
    }
  }
  function clearAuthorization() {
    authorization.hidden = true;
    authorization.removeAttribute('href');
  }
  function paint(next, message = null, code = null) {
    status = next;
    warning = code;
    badge.dataset.status = next;
    badge.textContent = LABELS[next][0];
    details.textContent = message || WARNINGS[code] || LABELS[next][1];
    connectButton.hidden = next === 'connected' || next === 'connecting' || Boolean(code);
    // A connection/error may still have a credential locally. Permit cleanup
    // even when the backend cannot conclusively report a connected state.
    disconnectButton.hidden = next !== 'connected' && next !== 'connecting' && next !== 'error' && !code;
    disconnectButton.textContent = next === 'error' || code ? 'Tentar desconectar' : 'Desconectar';
    connectButton.disabled = disconnectButton.disabled = refreshButton.disabled = busy || next === 'unknown';
    if (next !== 'connecting') clearAuthorization();
  }
  async function api(suffix, method = 'GET', payload={}) {
    const response = await requestFetch(`${BASE}/${suffix}`, { method, headers: { 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(payload) } : {}) });
    const data = await response.json();
    if (!response.ok && !warningCode(data)) {
      const error=Error('connector request failed');
      if(data?.code==='relay-revocation-save-failed')error.code=data.code;
      throw error;
    }
    return data;
  }
  async function update(action = 'status') {
    if (busy || panel.hidden) return;
    const v = ++version;
    busy = true;
    paint(status, null, warning);
    try {
      const answer = await api(action, action === 'status' ? 'GET' : 'POST');
      if (v !== version || panel.hidden) return;
      const next = connectorStatus(answer);
      // Preserve a known revocation warning during status-only refresh if an
      // older backend omits the code. The server should persist it durably.
      const code = warningCode(answer) || (action === 'status' && next === 'disconnected' && warning === 'revocation-warning' ? warning : null);
      if (action === 'connect' && next === 'connecting') {
        const url = officialAuthorizationUrl(answer.authorizationUrl);
        if (!url) { paint('error', 'Endereço de autorização ausente ou não reconhecido. Nenhuma página externa foi aberta.'); return; }
        authorization.href = url;
        authorization.hidden = false;
        // The visible link is a fallback when a normal browser blocks the popup.
        try { openExternal(url); } catch {}
      }
      paint(next, null, code);
      renderIdentity(answer);
      if(answer.inboxWarning==='relay-inbox-settings-write-failed'||answer.inboxWarning==='relay-revocation-save-failed')details.textContent+=' '+INBOX_REVOKE_WARNING;
      await loadInbox(v).catch(()=>{if(inboxState&&!panel.hidden&&v===version)inboxState.textContent='Não foi possível verificar as rotas.';});
    } catch {
      if (v === version && !panel.hidden) {
        paint('error', warning ? null : 'O serviço local do conector não respondeu. Atualize o status e tente novamente.', warning);
        renderIdentity(null);
      }
    } finally {
      if (v === version) {
        busy = false;
        if (!panel.hidden) {
          // Don't overwrite the actionable error detail set above.
          connectButton.disabled = disconnectButton.disabled = refreshButton.disabled = false;
          if(diagButton)diagButton.disabled=false;
        }
      }
    }
  }
  function stopPolling() { if (timer !== null) unschedule(timer); timer = null; }
  function hide() {
    ++version;
    busy = false;
    clearAuthorization();
    stopPolling();
    panel.hidden = true;
    renderIdentity(null);
    clearNonce();
    open.setAttribute('aria-expanded', 'false');
    const closedProfile = open.closest?.("details.profileMenu:not([open])");
    (closedProfile?.querySelector("summary") || open).focus();
  }
  function show() {
    if (!panel.hidden) return;
    panel.hidden = false;
    open.setAttribute('aria-expanded', 'true');
    paint('unknown', null, warning);
    renderIdentity(null);
    close.focus();
    void update();
    stopPolling();
    timer = schedule(() => {
      if (panel.hidden) { stopPolling(); return; }
      // Poll only in pending authorization; otherwise user controls refresh.
      if (status === 'connecting') void update();
    }, 3000);
  }
  open.onclick = show;
  close.onclick = hide;
  refreshButton.onclick = () => update();
  connectButton.onclick = () => update('connect');
  disconnectButton.onclick = () => update('disconnect');
  if(diagButton)diagButton.onclick=diagnose;
  if(inboxConfigure)inboxConfigure.onclick=()=>configureInbox(false);
  if(inboxDisable)inboxDisable.onclick=()=>configureInbox(true);
  panel.addEventListener('click', (event) => { if (event.target === panel) hide(); });
  doc.addEventListener('keydown', (event) => {
    if (panel.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); hide(); }
    if (event.key === 'Tab') {
      const focusable = [close, connectButton, disconnectButton, refreshButton, authorization, diagButton,...(inboxPanel&&!inboxPanel.hidden?[inboxProject,inboxSender,inboxSenderId,...(!inboxCalibration.hidden?[inboxMessage,inboxDelivery,inboxMarker,inboxAck]:[]),inboxConsent,...inboxSuggestionButtons,inboxConfigure,inboxDisable]:[])].filter(x => x && !x.hidden && !x.disabled);
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }, true);
  paint('unknown');
  return { show, hide, update, diagnose };
}

if (typeof document !== 'undefined') createConnectorsView();
