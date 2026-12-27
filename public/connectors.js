const BASE = '/api/connectors/agent-relay';
const LABELS = {
  disconnected: ['Desconectado', 'Conecte sua conta Agent Relay para trocar mensagens com os agentes do workspace que você escolher.'],
  connecting: ['Conectando', 'Conclua a autorização no navegador. O Noctan verifica o status enquanto esta tela está aberta.'],
  connected: ['Conectado', 'Você pode pedir ao Noctan para listar agentes, consultar a caixa de entrada e enviar mensagens pelo Agent Relay.'],
  error: ['Erro', 'Não foi possível confirmar a conexão. Atualize o status ou tente conectar novamente.'],
  unknown: ['Verificando', 'Aguarde a consulta ao serviço local.'],
};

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
  let timer = null, busy = false, version = 0, status = 'unknown';
  function clearAuthorization() {
    authorization.hidden = true;
    authorization.removeAttribute('href');
  }
  function paint(next, message = null) {
    status = next;
    badge.dataset.status = next;
    badge.textContent = LABELS[next][0];
    details.textContent = message || LABELS[next][1];
    connectButton.hidden = next === 'connected' || next === 'connecting';
    disconnectButton.hidden = next !== 'connected' && next !== 'connecting';
    connectButton.disabled = disconnectButton.disabled = refreshButton.disabled = busy || next === 'unknown';
    if (next !== 'connecting') clearAuthorization();
  }
  async function api(suffix, method = 'GET') {
    const response = await requestFetch(`${BASE}/${suffix}`, { method, headers: { 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}) });
    if (!response.ok) throw Error('connector request failed');
    return response.json();
  }
  async function update(action = 'status') {
    if (busy || panel.hidden) return;
    const v = ++version;
    busy = true;
    paint(status);
    try {
      const answer = await api(action, action === 'status' ? 'GET' : 'POST');
      if (v !== version || panel.hidden) return;
      const next = connectorStatus(answer);
      if (action === 'connect' && next === 'connecting') {
        const url = officialAuthorizationUrl(answer.authorizationUrl);
        if (!url) { paint('error', 'Endereço de autorização ausente ou não reconhecido. Nenhuma página externa foi aberta.'); return; }
        authorization.href = url;
        authorization.hidden = false;
        // The visible link is a fallback when a normal browser blocks the popup.
        try { openExternal(url); } catch {}
      }
      paint(next);
    } catch {
      if (v === version && !panel.hidden) paint('error', 'O serviço local do conector não respondeu. Atualize o status e tente novamente.');
    } finally {
      if (v === version) {
        busy = false;
        if (!panel.hidden) {
          // Don't overwrite the actionable error detail set above.
          connectButton.disabled = disconnectButton.disabled = refreshButton.disabled = false;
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
    open.setAttribute('aria-expanded', 'false');
    open.focus();
  }
  function show() {
    if (!panel.hidden) return;
    panel.hidden = false;
    open.setAttribute('aria-expanded', 'true');
    paint('unknown');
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
  panel.addEventListener('click', (event) => { if (event.target === panel) hide(); });
  doc.addEventListener('keydown', (event) => {
    if (panel.hidden) return;
    if (event.key === 'Escape') { event.preventDefault(); hide(); }
    if (event.key === 'Tab') {
      const focusable = [close, connectButton, disconnectButton, refreshButton, authorization].filter(x => !x.hidden && !x.disabled);
      const first = focusable[0], last = focusable.at(-1);
      if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  }, true);
  paint('unknown');
  return { show, hide, update };
}

if (typeof document !== 'undefined') createConnectorsView();
