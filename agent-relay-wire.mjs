import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { createRelayCoordinatorInbox } from "./agent-relay-hosted.mjs";

// Wire adapter for the hosted MCP inbox. No network, credentials, inference or
// filesystem access here. Never enable a worker until a controlled DM and
// acknowledge receipt establish the exact wire values, independently of policy.
const obj=x=>!!x&&typeof x==="object"&&!Array.isArray(x);
const id=x=>typeof x==="string"&&x.length>0&&x.length<=512;
const name=x=>id(x)&&/^[A-Za-z0-9_.:@-]+$/.test(x);
const bindingOK=b=>b?.state==="verified"&&b.inboxAvailable===true&&id(b.workspaceId)&&id(b.agentId)&&name(b.agentName);
const same=(a,b)=>a?.workspaceId===b?.workspaceId&&a?.agentId===b?.agentId&&a?.agentName===b?.agentName;
const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const plainPage=r=>obj(r)&&!r.error&&r.ok!==false&&!["error","failed","refused"].includes(r.status)&&Array.isArray(r.messages)&&r.messages.length<=100&&Array.isArray(r.acknowledged);
const rawDM=m=>obj(m)&&id(m.delivery_id)&&id(m.message_id)&&id(m.sender_id)&&name(m.sender)&&id(m.kind)&&
  id(m.channel_id)&&id(m.conversation_id)&&m.thread_id===null&&(m.reply_to==null)&&
  typeof m.text==="string"&&m.text.trim().length>0&&m.text.length<=12000;

// Expected message metadata must come from the trusted sender's send receipt,
// not the received text. The sender's roster identity must be verified first.
// Never print or return message text, delivery IDs or raw fields in a diagnostic.
export function proveHostedDirectMessage(raw,binding,expected) {
  check(bindingOK(binding)&&plainPage(raw)&&raw.acknowledged.length===0,"relay-wire-unverified");
  check(expected?.verifiedSender===true&&expected?.directTopLevel===true&&id(expected.messageId)&&
    id(expected.deliveryId)&&id(expected.senderId)&&name(expected.senderName)&&id(expected.marker)&&
    expected.senderId!==binding.agentId,"relay-nonce-unverified");
  const matches=raw.messages.filter(m=>m?.message_id===expected.messageId&&m?.delivery_id===expected.deliveryId);
  check(matches.length===1,"relay-nonce-unverified");
  const m=matches[0];
  // A nonce alone cannot prove a generic kind also distinguishes channel posts.
  // Accept only an explicitly direct-message discriminator, observed on that nonce.
  check(rawDM(m)&&/^(dm|direct[_-]message)$/.test(m.kind)&&m.sender_id===expected.senderId&&m.sender===expected.senderName&&m.text===expected.marker,
    "relay-nonce-unverified");
  return {version:1,workspaceId:binding.workspaceId,agentId:binding.agentId,agentName:binding.agentName,
    directKind:m.kind,directTopLevel:true,directProof:true};
}

// Only accept an explicit receipt for the exact single requested delivery ID.
// Other valid-looking result shapes intentionally fail until independently verified.
export function proveHostedAcknowledgement(raw,binding,directProof,expectedId) {
  check(bindingOK(binding)&&same(binding,directProof)&&directProof?.directProof===true&&
    plainPage(raw)&&id(expectedId)&&raw.acknowledged.length===1,"relay-ack-unverified");
  const value=raw.acknowledged[0];
  const format=value===expectedId?"id-string":obj(value)&&Object.keys(value).length===1&&value.delivery_id===expectedId?"delivery-id-object":null;
  check(format!==null,"relay-ack-unverified");
  return {...directProof,ackFormat:format,ackProof:true};
}

export function createVerifiedHostedWireAdapter(proof,binding) {
  check(bindingOK(binding)&&same(proof,binding)&&proof?.version===1&&proof.directProof===true&&
    proof.directTopLevel===true&&id(proof.directKind)&&/^(dm|direct[_-]message)$/.test(proof.directKind)&&proof.ackProof===true&&
    ["id-string","delivery-id-object"].includes(proof.ackFormat),"relay-wire-unverified");
  const bound={workspaceId:binding.workspaceId,agentId:binding.agentId,agentName:binding.agentName};
  return {
    normalizePage(raw,expected) {
      check(same(bound,expected)&&plainPage(raw)&&raw.acknowledged.length===0,"relay-page-unverified");
      // Do not guess a DM based on a channel ID or sender alone. Only the
      // authenticated inbox endpoint + proven direct kind and top-level shape.
      const counts=new Map();
      for(const m of raw.messages)if(id(m?.delivery_id))counts.set(m.delivery_id,(counts.get(m.delivery_id)||0)+1);
      const deliveries=raw.messages.filter(m=>rawDM(m)&&m.kind===proof.directKind&&counts.get(m.delivery_id)===1&&m.sender_id!==bound.agentId)
        .map(m=>({deliveryId:m.delivery_id,messageId:m.message_id,senderId:m.sender_id,senderName:m.sender,
          workspaceId:bound.workspaceId,recipientId:bound.agentId,kind:"dm",replyTo:null,text:m.text}));
      return {binding:bound,deliveries};
    },
    verifyAcknowledgement(raw,expected,deliveryIds) {
      if(!same(bound,expected)||!Array.isArray(deliveryIds)||deliveryIds.length!==1||!id(deliveryIds[0])||
         !plainPage(raw)||raw.acknowledged.length!==1)return false;
      const a=raw.acknowledged[0];
      return proof.ackFormat==="id-string"?a===deliveryIds[0]:
        obj(a)&&Object.keys(a).length===1&&a.delivery_id===deliveryIds[0];
    }
  };
}

// One explicit local consent revision, identity and exact sender ID per route.
// Same sender on two projects would be ambiguous and is rejected rather than
// routing by title or message contents. Project and existing coordinator are
// resolved again under the host's durable session transaction.
export function validateRelayInboxConsent(policy,binding) {
  if(!bindingOK(binding)||!same(policy,binding)||policy?.enabled!==true||
     policy.replyMode!=="notes-only"||policy.userOptIn!==true||!id(policy.revision)||
     !Array.isArray(policy.routes)||policy.routes.length===0||policy.routes.length>100)return null;
  const seen=new Set();
  for(const r of policy.routes) {
    if(!obj(r)||!id(r.senderId)||r.senderId===binding.agentId||!id(r.projectId)||
       r.sessionId!=="project-coordinator-"+r.projectId||seen.has(r.senderId))return null;
    seen.add(r.senderId);
  }
  return {enabled:true,replyMode:"notes-only",workspaceId:binding.workspaceId,agentId:binding.agentId,
    agentName:binding.agentName,revision:policy.revision,routes:policy.routes.map(r=>({...r}))};
}

// Only one worker may own this local file. Writes are atomic; failure leaves
// old ledger available and must not ACK a message. Never store message text
// or OAuth tokens. Caller supplies an app-owned path, not a path from Relay.
export function createLocalRelayLedger(path) {
  return {
    async load() {
      try { return await readFile(path,"utf8"); }
      catch(e){ if(e?.code==="ENOENT")return null;throw e; }
    },
    async save(value) {
      check(typeof value==="string"&&Buffer.byteLength(value)<=16*1024*1024,"relay-ledger-unverified");
      await mkdir(dirname(path),{recursive:true});
      const tmp=path+".stage-"+randomUUID();
      let f;
      try {
        f=await open(tmp,"wx",0o600);
        await f.writeFile(value);await f.sync();await f.close();f=null;
        await rename(tmp,path);
      } finally {
        if(f)await f.close().catch(()=>{});
        await rm(tmp,{force:true}).catch(()=>{});
      }
    }
  };
}

// Host integration constructor. It does not start a timer or write a file.
// The caller must provide local user consent, exact existing coordinator
// resolution, the durable locked session sink and independent wire proof.
export function createScopedHostedReceiver({connector,proof,binding,getConsent,store,resolveCoordinator,appendNotice,
  now,setTimer,clearTimer}) {
  const adapter=createVerifiedHostedWireAdapter(proof,binding);
  const transport=connector.hostedInboxTransport(adapter.normalizePage,adapter.verifyAcknowledgement);
  const getConfig=async()=>validateRelayInboxConsent(await getConsent(),transport.identity());
  return createRelayCoordinatorInbox({transport,store,getConfig,resolveCoordinator,appendNotice,
    intervalMs:60000,now,setTimer,clearTimer});
}

const bindingFromStatus=s=>({state:s?.status==="connected"&&s.identityState==="verified"?"verified":"unverified",
  workspaceId:s?.workspaceId,agentId:s?.agentId,agentName:s?.agentName,inboxAvailable:s?.inboxAvailable===true});
const routeFor=({senderId,senderName,projectId})=>{
  check(id(senderId)&&name(senderName)&&id(projectId),"relay-route-invalid");
  return {senderId,senderName,projectId,sessionId:"project-coordinator-"+projectId};
};
// Separate local config file (no secret, marker, message body or receipt ID).
// Only the host invokes these methods from the strict local UI route.
export function createHostedInboxManager({connector,settingsStore,ledgerStore,resolveCoordinator,appendNotice,
  now,setTimer,clearTimer}) {
  let value=null,worker=null,epoch=0,queue=Promise.resolve(),loaded=false,phase="not-configured";
  const binding=()=>bindingFromStatus(connector.status());
  const serial=fn=>{const p=queue.then(fn);queue=p.catch(()=>{});return p;};
  const valid=()=>validateRelayInboxConsent(value?.policy,binding());
  const validProof=()=>{try{createVerifiedHostedWireAdapter(value?.proof,binding());return value.proof;}catch{return null;}};
  const snapshot=()=>{let p=valid(), stats=worker?.status();
    const active=Boolean(p&&worker&&stats?.state==="polling");
    return {state:active?"polling":stats?.state==="paused-error"?"paused-error":phase==="revocation-save-failed"?phase:!p?"not-configured":phase,
      pollingActive:active,proofReady:Boolean(p&&validProof()),intervalSeconds:60,
      routes:p?.routes?.map(({senderId,senderName,projectId,sessionId})=>({senderId,senderName,projectId,sessionId}))||[],
      ...(stats?.code?{code:stats.code}:{}),...(stats?.lastCheck?{lastCheck:stats.lastCheck}:{})};
  };
  async function load() {
    if(loaded)return;
    loaded=true;
    try{const raw=await settingsStore.load();value=raw?JSON.parse(raw):null;}
    catch{value=null;phase="not-configured";}
  }
  function halt() {
    epoch++;const old=worker;worker=null;phase="not-configured";
    return old?.stop()||Promise.resolve();
  }
  async function save(next) {await settingsStore.save(JSON.stringify(next));value=next;}
  async function resolveRoute(route) {
    const t=await resolveCoordinator(route.projectId,route.sessionId);
    check(t?.id===route.sessionId&&t.projectId===route.projectId&&t.projectRole==="coordinator"&&
      t.workspaceConnected===true&&t.archived!==true,"relay-coordinator-unavailable");
  }
  function start() {
    const b=binding(), p=valid();
    if(!p||!value?.proof){phase="not-configured";return snapshot();}
    try{
      const e=epoch;
      worker=createScopedHostedReceiver({connector,proof:value.proof,binding:b,
        getConsent:async()=>epoch===e?value?.policy:null,store:ledgerStore,resolveCoordinator,
        appendNotice:n=>appendNotice(n,async()=>epoch===e?valid():null),now,setTimer,clearTimer});
      phase="configured";worker.start();
    }catch{worker=null;phase="not-configured";}
    return snapshot();
  }
  async function updateRoute(input,{calibrate=false}={}) {
    check(input?.userOptIn===true,"relay-consent-required");
    const wasRunning=Boolean(worker), stopped=halt(), e=epoch;
    return serial(async()=>{
      await stopped;await load();check(epoch===e,"relay-consent-revoked");
      const b=binding(), route=routeFor(input);
      check(bindingOK(b)&&route.senderId!==b.agentId,"relay-identity-unverified");
      const prior=valid();
      // Existing routes may remain but changing any consent invalidates in-flight
      // operations. Duplicate sender-project mapping must be explicitly revoked first.
      // A persisted proof can avoid another test nonce after a restart,
      // but persisted routes are NOT authority to resume delivery. Only the
      // routes active in this same process still carry current consent.
      const previous=wasRunning?(prior?.routes||[]):[];
      phase=prior?"awaiting-reconfirm":"not-configured";
      const duplicate=previous.find(r=>r.senderId===route.senderId);
      check(!duplicate||duplicate.projectId===route.projectId,"relay-route-ambiguous");
      const policy={enabled:true,userOptIn:true,replyMode:"notes-only",...b,revision:randomUUID(),
        routes:[...previous.filter(r=>r.senderId!==route.senderId),route]};
      check(validateRelayInboxConsent(policy,b),"relay-route-invalid");
      let proof=prior&&validProof(), directProof=null, calibratedReceipt=null;
      // Obtain owned sender proof from current authenticated roster; never trust
      // the caller's sender name or id alone.
      const t=connector.hostedInboxTransport((raw,expectedBinding)=>{
        directProof=proveHostedDirectMessage(raw,expectedBinding,{verifiedSender:true,directTopLevel:true,
          messageId:input.messageId,deliveryId:input.deliveryId,senderId:route.senderId,senderName:route.senderName,marker:input.marker});
        const m=raw.messages.find(x=>x.message_id===input.messageId&&x.delivery_id===input.deliveryId);
        return {binding:expectedBinding,deliveries:[{deliveryId:m.delivery_id,messageId:m.message_id,senderId:m.sender_id,
          senderName:m.sender,workspaceId:b.workspaceId,recipientId:b.agentId,kind:"dm",replyTo:null,text:m.text}]};
      },(raw,expectedBinding,ids)=>{
        calibratedReceipt=proveHostedAcknowledgement(raw,expectedBinding,directProof,ids[0]);return true;
      });
      check(await t.verifyOwnedSender(route,b),"relay-sender-unverified");
      check(epoch===e&&same(binding(),b),"relay-consent-revoked");
      await resolveRoute(route);
      if(!proof?.ackProof){
        check(calibrate&&input.authorizeNonceAck===true,"relay-calibration-required");
        check(epoch===e&&same(binding(),b),"relay-consent-revoked");
        // Read without ACK, only inspect exact test nonce.
        const page=await t.read(b), d=page.deliveries[0];
        check(epoch===e&&same(binding(),b)&&page.deliveries.length===1,"relay-consent-revoked");
        const key=createHash("sha256").update(JSON.stringify([b.workspaceId,b.agentId,d.messageId])).digest("hex");
        const readPolicy=async()=>epoch===e&&same(binding(),b)?validateRelayInboxConsent(policy,b):null;
        const receipt=await appendNotice({deliveryKey:key,projectId:route.projectId,sessionId:route.sessionId,
          senderId:d.senderId,senderName:d.senderName,messageId:d.messageId,text:d.text,replyTo:null,
          revision:policy.revision,kind:"relay-notice",untrusted:true},readPolicy);
        check(receipt?.durable===true,"relay-coordinator-unavailable");
        // Calibration ACK is authorized only for this exact user-approved nonce
        // after successful durable note. No retry if receipt shape differs.
        check(epoch===e&&same(binding(),b),"relay-consent-revoked");
        const ack=await t.acknowledge(b,[d.deliveryId]);
        check(ack?.accepted===true&&calibratedReceipt?.ackProof,"relay-ack-unverified");
        proof=calibratedReceipt;
      }
      check(epoch===e&&same(binding(),b),"relay-consent-revoked");
      createVerifiedHostedWireAdapter(proof,b);
      await save({version:1,policy,proof});
      // A concurrent stop invalidates consent even if the async disk write was
      // already running; queued disable persists the revoked state afterwards.
      if(epoch!==e){phase="not-configured";return snapshot();}
      return start();
    });
  }
  return {
    status:snapshot,
    async restore(){return serial(async()=>{
      await load();
      // Revocation may have stopped the worker in memory but failed to write
      // to disk (full disk, permissions, power loss). Never restore delivery
      // authority solely from an old file: require explicit local per-route
      // reconfirmation on every app boot. Keep the wire proof as a convenience.
      if(!worker&&phase!=="revocation-save-failed")phase=valid()?"awaiting-reconfirm":"not-configured";
      return snapshot();
    });},
    configure(input){return updateRoute(input,{calibrate:true});},
    disable(){const stopped=halt();return serial(async()=>{
      await stopped;await load();value=null;
      try{await save(null);}
      catch{
        phase="revocation-save-failed";
        // No current delivery is authorized. The old file may still exist.
        // A fresh process will also stay OFF until each route is confirmed.
        throw Object.assign(Error("relay-revocation-save-failed"),{code:"relay-revocation-save-failed"});
      }
      return snapshot();
    });},
    stop(){return halt();}
  };
}
