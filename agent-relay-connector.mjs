import { randomBytes, timingSafeEqual } from "node:crypto";
import { discoverHostedRelay, createHostedInboxTransport, relayArgs, relayToolObject, inspectHostedInbox } from "./agent-relay-hosted.mjs";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export const RELAY_RESOURCE = "https://agentrelay.com/cloud/api/v1/mcp/shared-sessions";
const ISSUER = "https://agentrelay.com/cloud";
const SCOPE = "relay:mcp";
const AUTH = ISSUER + "/oauth/authorize";
const TOKEN = ISSUER + "/api/oauth/token";
const REGISTER = ISSUER + "/api/oauth/register";
const REVOKE = ISSUER + "/api/oauth/revoke";
const PRM = ISSUER + "/.well-known/oauth-protected-resource/cloud/api/v1/mcp/shared-sessions";
const METADATA = new Set([PRM, ISSUER + "/.well-known/oauth-authorization-server", "https://agentrelay.com/.well-known/oauth-authorization-server/cloud",
  ISSUER + "/.well-known/openid-configuration", "https://agentrelay.com/.well-known/openid-configuration/cloud"]);
const CALLBACK_PATH = "/api/connectors/agent-relay/callback";
export const RELAY_PROXY_PATH = "/api/connectors/agent-relay/mcp";
export const RELAY_SERVER_NAME = "agent_relay";
const FLOW_MS = 10 * 60_000;

// Same guard used by HTTP routes and tests. OAuth callback is a browser
// navigation from Agent Relay and is authenticated by one-use state + issuer.
export function relayRequestAllowed(req, port, kind) {
  const h = req.headers || {};
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket?.remoteAddress);
  const hosts = ["127.0.0.1:" + port, "localhost:" + port];
  if (!local || !hosts.includes(String(h.host))) return false;
  if (kind === "proxy") return !h.origin;
  if (kind === "callback") return req.method === "GET";
  if (h.origin && !hosts.map(host => "http://" + host).includes(h.origin)) return false;
  if (h["sec-fetch-site"] === "cross-site") return false;
  return req.method !== "POST" || /^application\/json(?:;|$)/i.test(String(h["content-type"] || ""));
}

// Bulk approvals can never consume an individual Relay permission, even if
// another permission from the same session is answered while it is pending.
export async function decideApproval({ approvals, active, input, persistBypass }) {
  const a = approvals.get(input.id);
  if (!a) return { status: 404, body: { error: "Aprovação não encontrada ou expirada" } };
  const allow = input.allow === true;
  const bulk = allow && (input.allowAll === true || input.bypassAll === true);
  if (a.individual === true && bulk)
    return { status: 409, body: { error: "Esta ferramenta exige aprovação individual." } };
  const bypassAll = bulk && input.bypassAll === true;
  if (bypassAll) await persistBypass();
  if (approvals.get(input.id) !== a)
    return { status: 404, body: { error: "Aprovação não encontrada ou expirada" } };
  if (bulk) {
    const run = active.get(a.sessionId);
    if (run) run.autoApproveAll = true;
  }
  a.decide(allow, input.answers);
  if (bulk) {
    for (const [id, pending] of approvals) {
      if (id !== input.id && pending.sessionId === a.sessionId && pending.individual !== true)
        pending.decide(true);
    }
  }
  return { status: 200, body: { ok: true, allowAll: bulk && input.allowAll === true, bypassAll } };
}

function sameSecret(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
function safeDiscovery(value) {
  const m = value?.authorizationServerMetadata;
  const r = value?.resourceMetadata;
  return value?.authorizationServerUrl === ISSUER &&
    r?.resource === RELAY_RESOURCE &&
    r.authorization_servers?.length === 1 && r.authorization_servers[0] === ISSUER &&
    r.scopes_supported?.includes(SCOPE) &&
    m?.issuer === ISSUER &&
    m.authorization_endpoint === AUTH && m.token_endpoint === TOKEN &&
    m.registration_endpoint === REGISTER && m.revocation_endpoint === REVOKE &&
    m.code_challenge_methods_supported?.includes("S256") &&
    m.token_endpoint_auth_methods_supported?.includes("none") &&
    m.authorization_response_iss_parameter_supported === true;
}
function scopeIsRelay(scope) {
  return typeof scope === "string" && scope.trim() === SCOPE;
}
function safeCredentials(info, tokens) {
  return typeof info?.client_id === "string" && info.issuer === ISSUER &&
    !info.client_secret && tokens?.issuer === ISSUER &&
    typeof tokens.access_token === "string" && tokens.access_token.length > 0 &&
    String(tokens.token_type).toLowerCase() === "bearer" &&
    (tokens.scope === undefined || scopeIsRelay(tokens.scope));
}
function safeFetch(fetchImpl) {
  return (input, options = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = (options.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    const full = url.href;
    const allowed = METADATA.has(full) && method === "GET" ||
      [TOKEN, REGISTER, REVOKE].includes(full) && method === "POST" ||
      full === RELAY_RESOURCE && ["POST", "GET", "DELETE"].includes(method);
    if (!allowed || url.username || url.password) throw Error("Endpoint OAuth não permitido.");
    // No redirect may forward a code, bearer token or registration request.
    if (full === REGISTER) {
      const body = JSON.parse(String(options.body || "{}"));
      if (!scopeIsRelay(body.scope) || body.token_endpoint_auth_method !== "none") throw Error("Registro OAuth não permitido.");
    }
    if (full === TOKEN) {
      const body = new URLSearchParams(options.body);
      if (body.get("resource") !== RELAY_RESOURCE || (body.has("scope") && !scopeIsRelay(body.get("scope")))) throw Error("Recurso OAuth não permitido.");
    }
    const timeout = [TOKEN, REGISTER, REVOKE].includes(full) || METADATA.has(full) ? AbortSignal.timeout(15000) : undefined;
    const signal = timeout && options.signal ? AbortSignal.any([timeout, options.signal]) : timeout || options.signal;
    return fetchImpl(input, { ...options, ...(signal ? { signal } : {}), redirect: "error" });
  };
}
function safeTool(tool) {
  return typeof tool?.name === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(tool.name) &&
    tool.inputSchema?.type === "object";
}
function localUrl(port, path) { return "http://127.0.0.1:" + port + path; }

export function createAgentRelay({ port, store, fetchImpl = globalThis.fetch, now = Date.now }) {
  let current = null, operation = null, disconnecting = null, generation = 0, writes = Promise.resolve();
  let status = "disconnected", message = "", code = "", capability = null;
  const pendingRevocations = [];
  const fetch = safeFetch(fetchImpl);
  const snapshot = () => ({ status, ...(message ? { message } : {}), ...(code ? { code } : {}),
    ...(status === "connected" ? { tools: [...current.tools.keys()].map(name => ({ name })),
      identityState: current.hosted?.state || "unverified", pollingActive:false,
      ...(current.hosted?.state === "verified" ? {agentName:current.hosted.agentName, agentAddress:current.hosted.address,
        workspaceId:current.hosted.workspaceId, agentId:current.hosted.agentId, inboxAvailable:current.hosted.inboxAvailable,
        delivery:"polling-only"} : { identityCode:current.hosted?.code || "relay-discovery-unavailable", inboxAvailable:false,delivery:"manual" }) } : {}) });
  const fail = (reason, errorCode = "connector-error") => { status = "error"; message = reason; code = errorCode; capability = null; return snapshot(); };
  function ensure(record) {
    if (current !== record || record.generation !== generation) throw Error("Conexão encerrada.");
  }
  function persist(record) {
    // Serialized, generation checked; disconnect cannot race a late OAuth save.
    const op = writes.catch(() => {}).then(async () => {
      ensure(record);
      if (safeCredentials(record.info, record.tokens) && safeDiscovery(record.discovery))
        await store.save(JSON.stringify({ info: record.info, tokens: record.tokens, discovery: record.discovery }));
    });
    writes = op;
    return op;
  }
  async function revokeTokens(info, tokens) {
    if (!safeCredentials(info, tokens)) return true;
    const revoked = await Promise.allSettled([tokens.refresh_token, tokens.access_token].filter(Boolean).map(async token => {
      const response = await fetch(REVOKE, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token, client_id: info.client_id }), signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw Error("Revogação não confirmada.");
    }));
    return revoked.every(x => x.status === "fulfilled");
  }
  function queueRevoke(info, tokens) {
    if (safeCredentials(info, tokens) && !pendingRevocations.some(item => item.tokens.access_token === tokens.access_token))
      pendingRevocations.push({ info, tokens });
  }
  async function retryRevocations() {
    // Failed revocations are kept only in memory, never in protected storage.
    for (const item of [...pendingRevocations]) {
      if (await revokeTokens(item.info, item.tokens)) {
        const index = pendingRevocations.indexOf(item);
        if (index >= 0) pendingRevocations.splice(index, 1);
      }
    }
    return pendingRevocations.length === 0;
  }
  async function readStored(record) {
    const raw = await store.load();
    ensure(record);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!safeCredentials(saved.info, saved.tokens) || !safeDiscovery(saved.discovery))
      throw Error("Autorização salva inválida.");
    record.info = saved.info; record.tokens = saved.tokens; record.discovery = saved.discovery;
  }
  function makeRecord(allowBrowser) {
    const record = {
      generation, allowBrowser, state: randomBytes(32).toString("base64url"),
      expires: now() + FLOW_MS, verifier: null, url: null, tools: new Map(),
    };
    const provider = {
      get redirectUrl() { return localUrl(port, CALLBACK_PATH); },
      get clientMetadata() {
        return { client_name: "Noctan", application_type: "native", redirect_uris: [this.redirectUrl],
          grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
          token_endpoint_auth_method: "none", scope: SCOPE };
      },
      state() { ensure(record); return record.state; },
      clientInformation() { ensure(record); return record.info; },
      saveClientInformation(info) {
        ensure(record);
        if (info?.issuer !== ISSUER || typeof info.client_id !== "string" || info.client_secret)
          throw Error("Registro OAuth não corresponde ao Agent Relay.");
        record.info = info;
      },
      tokens() { ensure(record); return record.tokens; },
      async saveTokens(tokens) {
        if (!safeCredentials(record.info, tokens)) throw Error("Escopo OAuth inesperado.");
        if (current !== record || record.generation !== generation) {
          if (!await revokeTokens(record.info, tokens)) {
            queueRevoke(record.info, tokens);
            if (!current && status === "disconnected") {
              code = "revocation-warning"; message = "Desconectado localmente; revogação remota não confirmada.";
            }
          }
          throw Error("Conexão encerrada.");
        }
        record.tokens = tokens;
        await persist(record);
      },
      saveDiscoveryState(value) {
        ensure(record);
        if (!safeDiscovery(value)) throw Error("Metadata OAuth inesperada.");
        record.discovery = value;
      },
      discoveryState() { ensure(record); return record.discovery; },
      saveCodeVerifier(verifier) {
        ensure(record);
        if (!record.allowBrowser || now() >= record.expires || typeof verifier !== "string" || verifier.length < 43)
          throw Error("Autorização interativa necessária.");
        record.verifier = verifier;
      },
      codeVerifier() { ensure(record); if (!record.verifier) throw Error("PKCE ausente."); return record.verifier; },
      redirectToAuthorization(url) {
        ensure(record);
        const parsed = new URL(url);
        if (!record.allowBrowser || now() >= record.expires ||
            parsed.origin + parsed.pathname !== AUTH ||
            parsed.username || parsed.password || parsed.hash ||
            !sameSecret(parsed.searchParams.get("state"), record.state) ||
            parsed.searchParams.get("redirect_uri") !== this.redirectUrl ||
            parsed.searchParams.get("code_challenge_method") !== "S256" ||
            parsed.searchParams.get("response_type") !== "code" ||
            parsed.searchParams.get("resource") !== RELAY_RESOURCE ||
            !scopeIsRelay(parsed.searchParams.get("scope")))
          throw Error("Redirecionamento OAuth não permitido.");
        record.url = parsed.href;
      },
      async invalidateCredentials(scope) {
        ensure(record);
        if (scope === "all" || scope === "client") record.info = undefined;
        if (scope === "all" || scope === "tokens" || scope === "client") {
          record.tokens = undefined;
          if (status === "connected") fail("Autorização expirada. Conecte novamente.");
          const op = writes.catch(() => {}).then(async () => { ensure(record); await store.remove(); });
          writes = op; await op;
        }
        if (scope === "all" || scope === "verifier") record.verifier = null;
        if (scope === "all" || scope === "discovery") record.discovery = undefined;
      },
    };
    record.provider = provider;
    return record;
  }
  function transportFor(record) {
    return new StreamableHTTPClientTransport(new URL(RELAY_RESOURCE), { authProvider: record.provider, fetch, redirectPolicy: "same-origin" });
  }
  async function closeRecord(record) {
    if (!record) return;
    await Promise.allSettled([record.client?.close(), record.transport?.close()]);
  }
  async function handshake(record) {
    ensure(record);
    record.transport = transportFor(record);
    record.client = new Client({name: "noctan-agent-relay", version: "1.0.0"}, {capabilities: {}});
    await record.client.connect(record.transport, { timeout: 15000 });
    ensure(record);
    let cursor, all = [];
    for (let i = 0; i < 20; i++) {
      const result = await record.client.listTools(cursor ? { cursor } : undefined, { timeout: 15000 });
      ensure(record);
      all.push(...result.tools.filter(safeTool));
      if (!result.nextCursor) { cursor = undefined; break; }
      if (result.nextCursor === cursor) throw Error("Lista de ferramentas inválida.");
      cursor = result.nextCursor;
    }
    if (cursor) throw Error("Lista de ferramentas excedeu o limite.");
    if (!safeCredentials(record.info, record.tokens) || !safeDiscovery(record.discovery)) throw Error("Conexão sem autorização verificada.");
    record.tools = new Map(all.map(t => [t.name, t]));
    // OAuth already approved the name; join that exact hosted identity, not a second agent.
    // Missing schema/capability keeps the connector available for manual tools.
    record.hosted = await discoverHostedRelay({tools:record.tools,invoke:async req=>{
      ensure(record);const result=await record.client.callTool(req,undefined,{timeout:15000});ensure(record);return result;
    }});
    ensure(record);
    if (!safeCredentials(record.info, record.tokens) || !safeDiscovery(record.discovery)) throw Error("Conexão sem autorização verificada.");
    record.state = null; record.verifier = null; record.url = null; record.allowBrowser = false;
    capability = randomBytes(32).toString("base64url");
    status = "connected"; message = ""; code = "";
    record.client.onclose = () => { if (current === record && status === "connected") fail("Conexão com Agent Relay encerrada. Conecte novamente."); };
    return snapshot();
  }
  async function begin(allowBrowser) {
    if (disconnecting) await disconnecting;
    if (code === "local-delete-failed" || code === "revocation-warning") return snapshot();
    if (status === "connected") return snapshot();
    if (status === "connecting" && current?.url && current.expires > now())
      return allowBrowser ? { ...snapshot(), authorizationUrl: current.url } : snapshot();
    if (operation) { await operation; return status === "connecting" && current?.url && allowBrowser ? { ...snapshot(), authorizationUrl: current.url } : snapshot(); }
    const old = current;
    generation++;
    const record = makeRecord(allowBrowser);
    current = record; capability = null; status = "connecting"; message = ""; code = "";
    const run = (async () => {
      try {
        await closeRecord(old);
        await readStored(record);
        if (!allowBrowser && !record.tokens) { status = "disconnected"; return snapshot(); }
        return await handshake(record);
      } catch {
        if (current !== record || record.generation !== generation) return snapshot();
        if (allowBrowser && record.url && record.verifier && now() < record.expires)
          return { ...snapshot(), authorizationUrl: record.url };
        await closeRecord(record);
        if (!allowBrowser) { status = "disconnected"; message = "Reconecte o Agent Relay para continuar."; return snapshot(); }
        return fail("Não foi possível conectar ao Agent Relay. Tente novamente.");
      } finally { if (operation === run) operation = null; }
    })();
    operation = run;
    return run;
  }
  return {
    status() {
      if (status === "connecting" && current?.url && now() >= current.expires) {
        current.verifier = null; current.url = null; current.state = null; current.allowBrowser = false;
        return fail("Autorização expirada. Conecte novamente.");
      }
      return snapshot();
    },
    connect() { return begin(true); },
    restore() { return begin(false); },
    async callback(params) {
      const record = current;
      // Invalid/foreign callback neither invalidates nor consumes another pending authorization.
      if (status !== "connecting" || !record?.url || !record.verifier || now() >= record.expires ||
          params.getAll("state").length !== 1 || !sameSecret(params.get("state"), record.state) ||
          params.getAll("iss").length !== 1 || params.get("iss") !== ISSUER)
        return false;
      const code = params.get("code");
      record.state = null; record.url = null; record.allowBrowser = false;
      if (params.has("error") || params.getAll("code").length !== 1 || !code || code.length > 4096) {
        record.verifier = null;
        fail("Autorização cancelada ou recusada.");
        return false;
      }
      const exchange = (async () => {
      try {
        await record.transport.finishAuth(code);
        ensure(record);
        record.verifier = null;
        await closeRecord(record);
        await handshake(record);
        return true;
      } catch {
        if (current === record && record.generation === generation) fail("Autorização não concluída. Conecte novamente.");
        return false;
      } finally { record.verifier = null; if (operation === exchange) operation = null; }
      })();
      operation = exchange;
      return exchange;
    },
    definition() {
      if (status !== "connected" || !capability) return undefined;
      return { type: "http", url: localUrl(port, RELAY_PROXY_PATH), headers: { Authorization: "Bearer " + capability } };
    },
    acceptsProxy(auth) { return status === "connected" && !!capability && sameSecret(auth, "Bearer " + capability); },
    async inspectInbox() {
      const record=current;ensure(record);
      if(status!=="connected"||record.hosted?.state!=="verified"||!record.hosted.inboxAvailable)
        throw Error("Agent Relay não verificado.");
      if(record.diagnosticInFlight) throw Error("Diagnóstico já em andamento.");
      record.diagnosticInFlight=true;
      try {
        return await inspectHostedInbox({tools:record.tools,identity:()=>current===record&&status==="connected"?record.hosted:null,
          invoke:async req=>{ensure(record);const result=await record.client.callTool(req,undefined,{timeout:15000});ensure(record);return result;}});
      } finally {record.diagnosticInFlight=false;}
    },
    hostedInboxTransport(normalizePage,verifyAcknowledgement) {
      const record=current;ensure(record);
      if(status!=="connected"||record.hosted?.state!=="verified"||!record.hosted.inboxAvailable)
        throw Error("Identidade do Agent Relay não verificada.");
      const invoke=async req=>{
        ensure(record);if(status!=="connected")throw Error("Agent Relay desconectado.");
        try {
          const result=await record.client.callTool(req,undefined,{timeout:15000});
          ensure(record);return result;
        } catch(error) {
          if (error instanceof UnauthorizedError || [401,403].includes(error?.status) || [401,403].includes(error?.code)) {
            if(current===record) fail("Autorização expirada. Conecte novamente.");
            throw Object.assign(new Error("relay-authorization-expired"),{code:"relay-authorization-expired"});
          }
          throw error;
        }
      };
      const identity=()=>current===record&&status==="connected"?record.hosted:null;
      const verifyOwnedSender=async (sender,binding)=>{
        if(!identity()||binding.agentId!==record.hosted.agentId) return false;
        const roster=relayToolObject(await invoke(relayArgs(record.tools,"list_relay_agents",{exact_agent:sender.senderName,status:"all"})));
        return roster.workspace_id===binding.workspaceId&&roster.truncated===false&&Array.isArray(roster.agents)&&
          roster.agents.filter(a=>a.is_mine===true&&a.agent_id===sender.senderId&&
            (a.name===sender.senderName||a.address===sender.senderName)).length===1;
      };
      return createHostedInboxTransport({tools:record.tools,invoke,identity,normalizePage,verifyAcknowledgement,verifyOwnedSender});
    },
    async proxyServer() {
      const record = current; ensure(record);
      if (status !== "connected") throw Error("Agent Relay desconectado.");
      const server = new Server({ name: "noctan-agent-relay", version: "1.0.0" }, { capabilities: { tools: {} } });
      server.setRequestHandler(ListToolsRequestSchema, async () => {
        ensure(record);
        return { tools: [...record.tools.values()] };
      });
      server.setRequestHandler(CallToolRequestSchema, async req => {
        ensure(record);
        if (!record.tools.has(req.params.name)) throw Error("Ferramenta não disponível.");
        try {
          const result = await record.client.callTool(req.params, undefined, { timeout: 60000 });
          ensure(record);
          return result;
        } catch (error) {
          if (error instanceof UnauthorizedError && current === record) fail("Autorização expirada. Conecte novamente.");
          return { isError: true, content: [{ type: "text", text: "Não foi possível executar a ferramenta do Agent Relay. Confira a conexão." }] };
        }
      });
      return server;
    },
    async disconnect() {
      if (disconnecting) return disconnecting;
      const record = current;
      generation++; current = null; capability = null; operation = null; status = "disconnected"; message = ""; code = "";
      const run = (async () => {
        let tokens = record?.tokens, info = record?.info;
        try {
          await writes.catch(() => {});
          if (!tokens) {
            // The desktop may have been restarted before restore completed.
            try {
              const saved = JSON.parse(await store.load() || "null");
              if (safeCredentials(saved?.info, saved?.tokens)) { tokens = saved.tokens; info = saved.info; }
            } catch {}
          }
          await store.remove();
        } catch {
          queueRevoke(info, tokens);
          await closeRecord(record);
          await retryRevocations();
          return fail("Não foi possível apagar a autorização local. Tente desconectar novamente.", "local-delete-failed");
        }
        await closeRecord(record);
        queueRevoke(info, tokens);
        if (!await retryRevocations()) {
          code = "revocation-warning"; message = "Desconectado localmente; revogação remota não confirmada.";
        }
        return snapshot();
      })();
      disconnecting = run;
      try { return await run; } finally { if (disconnecting === run) disconnecting = null; }
    },
  };
}
