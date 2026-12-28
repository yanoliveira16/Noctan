import { randomUUID } from "node:crypto";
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
  check(rawDM(m)&&m.sender_id===expected.senderId&&m.sender===expected.senderName&&m.text===expected.marker,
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
    proof.directTopLevel===true&&id(proof.directKind)&&proof.ackProof===true&&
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
