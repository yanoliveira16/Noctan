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
  let timer = null, busy = false, version = 0, status = 'unknown', warning = null;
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
  async function api(suffix, method = 'GET') {
    const response = await requestFetch(`${BASE}/${suffix}`, { method, headers: { 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: '{}' } : {}) });
    const data = await response.json();
    if (!response.ok && !warningCode(data)) throw Error('connector request failed');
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
    } catch {
      if (v === version && !panel.hidden) {
        paint('error', warning ? null : 'O serviço local do conector não respondeu. Atualize o status e tente novamente.', warning);
      }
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
    paint('unknown', null, warning);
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
