// Pure state reference for Agent Relay phase 2. Not imported by Noctan's runtime.
// Adapter must obtain sender/recipient IDs and trust decisions from the authorized connector;
// neither a message's text nor a claimed sender name proves identity or grants authority.
const APP_MAX_PAGE = 100;
const MAX_PEER_REQUESTS = 3;
const MAX_ALL_REQUESTS = 10;
const WINDOW_MS = 5 * 60 * 1000;
const id = x => typeof x === "string" && x.length > 0 && x.length <= 512;
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const copy = x => structuredClone(x);

export function createRelayState({ connectionId, workspaceId, agentId, cursor = "0" }) {
  assert([connectionId, workspaceId, agentId, cursor].every(id), "invalid relay binding");
  return { version: 1, connectionId, workspaceId, agentId, cursor, events: [], jobs: [] };
}

function validBinding(state, event) {
  return event.connectionId === state.connectionId && event.workspaceId === state.workspaceId &&
    event.recipientId === state.agentId;
}

function validateEvent(state, event) {
  assert(event && validBinding(state, event), "relay binding mismatch");
  assert([event.eventId, event.messageId, event.senderId].every(id), "invalid relay event IDs");
}

function authorized(state, event, policy) {
  // Revision changes invalidate queued work; a fresh server check is also mandatory at claim.
  return policy?.enabled === true && policy.connectionId === state.connectionId &&
    policy.workspaceId === state.workspaceId && policy.agentId === state.agentId &&
    id(policy.revision) && Array.isArray(policy.ownedPeerIds) &&
    policy.ownedPeerIds.includes(event.senderId) && event.serverTrusted === true &&
    event.serverAllowsReply === true;
}

function note(state, event, nowMs, policy, disposition) {
  const record = {
    eventId: event.eventId, messageId: event.messageId, senderId: event.senderId,
    requestId: id(event.requestId) ? event.requestId : null, disposition, receivedAt: nowMs,
  };
  state.events.push(record);
  if (disposition === "queued") {
    state.jobs.push({ ...record, status: "queued", consentRevision: policy.revision });
  }
  return record;
}

function disposition(state, event, policy, nowMs) {
  if (event.senderId === state.agentId) return "self";
  if (state.events.some(e => e.messageId === event.messageId)) return "duplicate-message";
  if (!authorized(state, event, policy)) return "notes-only";
  // The proposed application envelope is not a Relay API field. Unknown/ordinary text remains
  // notes-only until the person initiates it. Explicit initial requests alone can open a job.
  if (event.kind !== "request" || !id(event.requestId) || event.hop !== 0 ||
      event.replyTo != null || event.alreadyAnswered !== false) return "noninitial-or-unverified";
  if (state.jobs.some(j => j.senderId === event.senderId && j.requestId === event.requestId))
    return "duplicate-request";
  const recent = state.jobs.filter(j => j.receivedAt > nowMs - WINDOW_MS);
  if (recent.length >= MAX_ALL_REQUESTS ||
      recent.filter(j => j.senderId === event.senderId).length >= MAX_PEER_REQUESTS) return "local-budget";
  return "queued";
}

// Transaction boundary: caller must persist the FULL return state atomically before running
// any model. Cursor moves only once all events in a successfully fetched page are staged,
// including intentionally noted events. A malformed page throws without changing input state.
// No ordering by local time; the adapter preserves server order and exact opaque next cursor.
export function stageRelayPage(state, { events, nextCursor }, policy, nowMs) {
  assert(Array.isArray(events) && events.length <= APP_MAX_PAGE, "invalid or oversized page");
  assert(Number.isFinite(nowMs) && nowMs >= 0, "invalid clock");
  if (events.length) assert(id(nextCursor), "nonempty page without next cursor");
  if (nextCursor != null) assert(id(nextCursor), "invalid next cursor");
  for (const event of events) validateEvent(state, event);
  const next = copy(state), results = [];
  for (const event of events) {
    if (next.events.some(e => e.eventId === event.eventId)) {
      const seen = next.events.find(e => e.eventId === event.eventId);
      assert(seen.messageId === event.messageId && seen.senderId === event.senderId,
        "conflicting relay event ID");
      results.push({ eventId: event.eventId, disposition: "duplicate-event" });
      continue;
    }
    results.push(note(next, event, nowMs, policy, disposition(next, event, policy, nowMs)));
  }
  if (nextCursor != null) next.cursor = nextCursor;
  return { state: next, results };
}

// Claim only after a FRESH get_event/authorized read and current policy check. Persist before
// invoking inference or sending. Running/unknown jobs are never automatically claimed again.
export function claimRelayJob(state, event, policy) {
  validateEvent(state, event);
  const next = copy(state), job = next.jobs.find(j => j.eventId === event.eventId);
  if (!job || job.status !== "queued") return { state: next, claimed: false };
  assert(job.messageId === event.messageId && job.senderId === event.senderId &&
    job.requestId === event.requestId, "relay job identity mismatch");
  if (!authorized(next, event, policy) || policy.revision !== job.consentRevision ||
      event.kind !== "request" || event.hop !== 0 || event.replyTo != null ||
      event.alreadyAnswered !== false) {
    job.status = "blocked";
    return { state: next, claimed: false };
  }
  job.status = "running";
  return { state: next, claimed: true };
}

// Terminal includes uncertainty: reconcile manually by provider receipt, never blind resend.
export function finishRelayJob(state, eventId, outcome, outboundMessageId = null) {
  assert(["sent", "failed", "unknown", "manual"].includes(outcome), "invalid terminal outcome");
  if (outcome === "sent") assert(id(outboundMessageId), "send receipt required");
  const next = copy(state), job = next.jobs.find(j => j.eventId === eventId);
  assert(job?.status === "running", "relay job is not running");
  job.status = outcome;
  job.outboundMessageId = id(outboundMessageId) ? outboundMessageId : null;
  return next;
}
