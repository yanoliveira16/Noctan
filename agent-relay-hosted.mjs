import { createHash } from "node:crypto";

const URL = "https://agentrelay.com/cloud/api/v1/mcp/shared-sessions";
const id = x => typeof x === "string" && x.length > 0 && x.length <= 512;
const obj = x => x && typeof x === "object" && !Array.isArray(x);
const bad = code => Object.assign(new Error(code), { code });
const need = (ok, code) => { if (!ok) throw bad(code); };
const same = (a,b) => a?.workspaceId === b?.workspaceId && a?.agentId === b?.agentId && a?.agentName === b?.agentName;
const safeName = x => id(x) && /^[A-Za-z0-9_.:@-]+$/.test(x);

export function relayToolObject(result) {
  need(!result?.isError, "relay-tool-refused");
  if (obj(result?.structuredContent)) return result.structuredContent;
  const texts = result?.content?.filter(x => x?.type === "text") || [];
  need(texts.length === 1 && typeof texts[0].text === "string", "relay-result-shape");
  let data;
  try { data = JSON.parse(texts[0].text); } catch { throw bad("relay-result-shape"); }
  need(obj(data), "relay-result-shape");
  return data;
}

// Only documented tools and advertised parameters. Defensive subset of JSON schema:
// unknown required properties or untyped inputs require a manual review, not speculation.
export function relayArgs(tools, name, args) {
  const schema = tools.get(name)?.inputSchema;
  need(schema?.type === "object" && obj(schema.properties), "relay-tool-unavailable");
  need((schema.required || []).every(k => Object.hasOwn(args,k)), "relay-required-parameter");
  for (const [k,v] of Object.entries(args)) {
    const p = schema.properties[k];
    need(p && (p.type === "string" && typeof v === "string" || p.type === "array" &&
      p.items?.type === "string" && Array.isArray(v) && v.every(id)), "relay-parameter-shape");
    if (p.enum) need(p.enum.includes(v), "relay-parameter-enum");
    if (p.minLength != null) need(v.length >= p.minLength, "relay-parameter-length");
    if (p.maxLength != null) need(v.length <= p.maxLength, "relay-parameter-length");
    if (p.maxItems != null) need(v.length <= p.maxItems, "relay-parameter-length");
  }
  return { name, arguments: args };
}
export async function discoverHostedRelay({ tools, invoke }) {
  const call = async (name,args={}) => relayToolObject(await invoke(relayArgs(tools,name,args)));
  try {
    const desc = await call("describe_capabilities");
    const name = desc.connection?.agent_name, workspaceId = desc.workspace?.workspace_id;
    need(desc.endpoint?.url === URL && desc.connection?.auth_mode === "oauth" &&
      desc.connection?.scopes?.includes("relay:mcp") && safeName(name) && id(workspaceId), "relay-identity-unverified");
    const group = desc.groups?.find(g=>g.id === "relay_messaging" && g.status === "available");
    need(group?.tools?.includes("join_relay") && group.tools.includes("relay_status") &&
      group.tools.includes("list_relay_agents"), "relay-join-unavailable");
    // OAuth chose the name. No desktop identity, alternate name, credentials or provider key.
    const join = await call("join_relay", {name, description:"Noctan hosted connector"});
    need(join.linked === "hosted" || join.already_joined === true, "relay-join-unverified");
    const status = await call("relay_status");
    // Verify the individual approved identity through the server and exact owned roster.
    // If the live status schema is not understood, fail closed, remain OAuth-connected.
    const statusName = typeof status.agent === "string" ? status.agent : status.agent?.name ?? status.name ?? status.agent_name;
    const statusAddress = status.address ?? status.agent?.address;
    need(statusName === name || (safeName(statusAddress) && statusAddress.startsWith(name+"@")), "relay-status-unverified");
    if (statusName != null) need(statusName === name || statusName === statusAddress, "relay-identity-mismatch");
    if (status.workspace_id != null) need(status.workspace_id === workspaceId, "relay-identity-mismatch");
    const roster = await call("list_relay_agents",{exact_agent:name,status:"all"});
    need(roster.workspace_id === workspaceId && roster.truncated === false && Array.isArray(roster.agents), "relay-roster-unverified");
    const own = roster.agents.filter(a=>a.name===name && a.is_mine===true && id(a.agent_id) &&
      safeName(a.address) && a.address.startsWith(name+"@"));
    need(own.length===1 && (!statusAddress || own[0].address===statusAddress), "relay-roster-unverified");
    const agentId = own[0].agent_id, address=own[0].address;
    let inboxAvailable=false;
    if (group.tools.includes("check_relay_inbox")) {
      try { relayArgs(tools,"check_relay_inbox",{}); inboxAvailable=true; } catch {}
    }
    return {state:"verified",workspaceId,agentId,agentName:name,address,inboxAvailable,delivery:"polling-only"};
  } catch(error) {
    // No raw provider data, no secrets, and no claim of message delivery on a tool listing.
    return { state:"unverified", code: typeof error?.code==="string" && /^relay-[a-z-]+$/.test(error.code) ? error.code : "relay-discovery-failed",
      inboxAvailable:false,delivery:"manual" };
  }
}

// Shared-sessions uses durable delivery_id acknowledgments, not the cursor of relay-events.
// The exact raw response layout must be verified on Noctan's authorized session before enabling.
// This adapter exposes only a documented read and acknowledge, never send/launch/admin tools.
export function createHostedInboxTransport({ tools, invoke, identity, normalizePage, verifyAcknowledgement, verifyOwnedSender }) {
  return {
    identity,
    async read(expected) {
      need(same(identity(), expected), "relay-identity-changed");
      // normalizePage is a trusted local adapter, never data/code supplied by the agent.
      need(typeof normalizePage === "function", "relay-wire-unverified");
      const raw = relayToolObject(await invoke(relayArgs(tools,"check_relay_inbox",{})));
      need(same(identity(), expected), "relay-identity-changed");
      const page = normalizePage(raw, expected);
      need(obj(page) && same(page.binding,expected) && Array.isArray(page.deliveries) && page.deliveries.length<=100,
        "relay-page-unverified");
      return page;
    },
    async acknowledge(expected, deliveryIds) {
      need(same(identity(), expected) && Array.isArray(deliveryIds) && deliveryIds.length===1 && deliveryIds.every(id),
        "relay-ack-unverified");
      // The provider's raw ACK result shape must be verified before sending one.
      need(typeof verifyAcknowledgement==="function","relay-ack-wire-unverified");
      const result=relayToolObject(await invoke(relayArgs(tools,"check_relay_inbox",{acknowledge:deliveryIds})));
      need(same(identity(),expected)&&verifyAcknowledgement(result,expected,deliveryIds)===true,"relay-ack-unverified");
      // A returned batch may contain other deliveries. They are NOT acknowledged here.
      return {accepted:true};
    },
    verifyOwnedSender,
  };
}

const payloadHash=d=>createHash("sha256").update(JSON.stringify([d.text,d.replyTo])).digest("hex");
const ledgerKey=(binding, delivery)=>createHash("sha256").update(JSON.stringify([binding.workspaceId,binding.agentId,delivery.messageId])).digest("hex");
const maxLedger=10000;
function validateLedger(value,binding) {
  if (!value) return {version:1,binding:{workspaceId:binding.workspaceId,agentId:binding.agentId,agentName:binding.agentName},records:[]};
  const s=JSON.parse(value);
  need(s.version===1 && same(s.binding,binding) && Array.isArray(s.records) && s.records.length<=maxLedger &&
    s.records.every(r=>id(r.key)&&id(r.messageId)&&id(r.senderId)&&id(r.deliveryId)&&id(r.projectId)&&id(r.sessionId)&&
      id(r.revision)&&id(r.payloadHash)&&["staged","noted"].includes(r.state)),"relay-ledger-unverified");
  return s;
}
function validPolicy(policy,binding) {
  return policy?.enabled===true && policy.replyMode==="notes-only" && same(policy,binding) &&
    id(policy.revision) && Array.isArray(policy.routes);
}
function route(policy,d) {
  const routes=policy.routes.filter(r=>r.senderId===d.senderId && id(r.projectId) && id(r.sessionId));
  return routes.length===1 ? routes[0] : null;
}
function validDelivery(d,b) {
  return obj(d)&&id(d.deliveryId)&&id(d.messageId)&&id(d.senderId)&&safeName(d.senderName)&&
    d.workspaceId===b.workspaceId&&d.recipientId===b.agentId&&d.kind==="dm"&&
    (d.replyTo===null||id(d.replyTo))&&typeof d.text==="string"&&d.text.length>0&&d.text.length<=12000;
}

// In-process serial worker. Host must construct one per connector and use protected atomic
// storage, a fresh config read, exact coordinator resolution and an idempotent notice sink.
// It has no inference API and no send API; all DMs are data, never authority.
export function createRelayCoordinatorInbox({transport, store, getConfig, resolveCoordinator, appendNotice,
  now=Date.now, setTimer=setTimeout, clearTimer=clearTimeout, intervalMs=60000}) {
  let busy=null,timer=null,started=false,epoch=0,failures=0,last={state:"disabled",delivered:0,pending:0};
  const snapshot=()=>({...last});
  async function cycle(e) {
    let binding=transport.identity(), policy=await getConfig();
    if (epoch!==e || binding?.state!=="verified" || !binding.inboxAvailable || !validPolicy(policy,binding))
      return {state:"disabled",delivered:0,pending:0};
    let ledger=validateLedger(await store.load(),binding);
    const page=await transport.read(binding);
    need(Array.isArray(page?.deliveries)&&page.deliveries.length<=100&&same(page.binding,binding),"relay-page-unverified");
    let delivered=0,pending=0;
    const current=async (d,r)=>{
      const p=await getConfig();
      return epoch===e && same(transport.identity(),binding) && validPolicy(p,binding)&&p.revision===policy.revision&&
        route(p,d)?.projectId===r.projectId&&route(p,d)?.sessionId===r.sessionId;
    };
    for(const d of page.deliveries) {
      if (!validDelivery(d,binding)||d.senderId===binding.agentId) { pending++; continue; }
      const r=route(policy,d);
      if (!r || !await current(d,r) || !await transport.verifyOwnedSender(d,binding)) { pending++; continue; }
      const target=await resolveCoordinator(r.projectId,r.sessionId);
      if (!target||target.id!==r.sessionId||target.projectId!==r.projectId||target.projectRole!=="coordinator"||
        target.archived===true||target.workspaceConnected!==true) { pending++; continue; }
      const key=ledgerKey(binding,d);
      let record=ledger.records.find(x=>x.key===key);
      if (record) {
        // Same message delivered twice to this identity is one note. A changed mapping,
        // sender, or consent must not route an old staged message to a new project.
        if (record.senderId!==d.senderId||record.projectId!==r.projectId||record.sessionId!==r.sessionId||
            record.revision!==policy.revision||record.payloadHash!==payloadHash(d)) { pending++; continue; }
      } else {
        need(ledger.records.length<maxLedger,"relay-ledger-full");
        record={key,messageId:d.messageId,senderId:d.senderId,deliveryId:d.deliveryId,projectId:r.projectId,
          sessionId:r.sessionId,revision:policy.revision,payloadHash:payloadHash(d),state:"staged"};
        ledger.records.push(record);
        // Stage durable metadata before any delivery to the local coordinator.
        await store.save(JSON.stringify(ledger));
      }
      if (record.state==="staged") {
        if (!await current(d,r)) { pending++; continue; }
        // Sink must recheck the coordinator/config in its own atomic write and dedup by key;
        // no prompt, no auto-model, no new conversation.
        const receipt=await appendNotice({deliveryKey:key,projectId:r.projectId,sessionId:r.sessionId,
          senderId:d.senderId,senderName:d.senderName,messageId:d.messageId,text:d.text,replyTo:d.replyTo,
          revision:policy.revision,kind:"relay-notice",untrusted:true});
        if (receipt?.durable!==true) { pending++; continue; }
        record.state="noted"; await store.save(JSON.stringify(ledger)); delivered++;
      }
      if (!await current(d,r)) { pending++; continue; }
      const ack=await transport.acknowledge(binding,[d.deliveryId]);
      need(ack?.accepted===true,"relay-ack-unverified");
    }
    return {state:"polling",delivered,pending,lastCheck:now()};
  }
  function tick() {
    if (busy) return busy;
    const e=epoch;
    busy=cycle(e).then(out=>{failures=0;if(epoch===e)last=out;return snapshot();},error=>{
      failures++;if(epoch===e)last={state:"paused-error",delivered:0,pending:0,lastCheck:now(),
        code:typeof error?.code==="string"&&/^relay-[a-z-]+$/.test(error.code)?error.code:"relay-inbox-failed"};
      return snapshot();
    }).finally(()=>{busy=null;});
    return busy;
  }
  async function schedule() {
    const e=epoch;
    await tick();
    if(started&&epoch===e) {
      // Identity/schema or permission errors stop; transient errors use bounded retry.
      if(last.state==="paused-error" && last.code!=="relay-inbox-failed") { started=false; return; }
      timer=setTimer(schedule,Math.min(300000,Math.max(60000,intervalMs)*Math.pow(2,Math.min(failures,3))));
    }
  }
  return { status:snapshot, tick,
    start(){ if(started)return;started=true;void schedule(); },
    stop(){started=false;epoch++;if(timer)clearTimer(timer);timer=null;last={state:"disabled",delivered:0,pending:0};return busy||Promise.resolve();}
  };
}

const DIAG_FIELDS = new Set(("type properties required items additionalProperties enum " +
 "agent agent_id agentId agent_name agentName address workspace workspace_id workspaceId recipient recipient_id recipientId recipient_agent_id " +
 "sender sender_id senderId sender_agent_id from from_agent_id fromAgentId to to_agent_id " +
 "delivery delivery_id deliveryId deliveries message message_id messageId messages content body text " +
 "reply_to replyTo thread_id conversation_id channel channel_id kind status unread acknowledged acknowledge limit cursor next_cursor polling_active " +
 "data result results events event_id eventId nextSteps trusted allowed reply_mode").split(" "));
const diagType = x => x===null?"null":Array.isArray(x)?"array":typeof x;
// Never echo values, arbitrary keys, field descriptions, examples, tokens or message text.
export function relayDiagnosticShape(value,depth=0,budget={left:256}) {
  const type=diagType(value);
  if(--budget.left<0||depth>=5||!(type==="object"||type==="array"))return {type};
  if(type==="array")return {type,samples:value.slice(0,3).map(x=>relayDiagnosticShape(x,depth+1,budget))};
  const keys=Object.keys(value),allowed=keys.filter(k=>DIAG_FIELDS.has(k)).sort().slice(0,32);
  return {type,fields:allowed.map(key=>({key,shape:relayDiagnosticShape(value[key],depth+1,budget)})),otherFields:keys.length-allowed.length};
}
export async function inspectHostedInbox({tools,invoke,identity}) {
  const binding=identity();
  need(binding?.state==="verified"&&binding.inboxAvailable,"relay-identity-unverified");
  const args=relayArgs(tools,"check_relay_inbox",{});
  const schema=tools.get(args.name).inputSchema;
  const raw=relayToolObject(await invoke(args));
  need(same(identity(),binding),"relay-identity-changed");
  return {status:"observed-shape-only",acknowledged:false,pollingActive:false,
    input:relayDiagnosticShape(schema),output:relayDiagnosticShape(raw)};
}
