# Hosted Relay inbox: adapter and evidence gate (draft)

## Real evidence, no guessed wire values

On 2026-12-28 the Windows 1.0.82-local.1 app confirmed its hosted OAuth identity in
`relay_status` and an independently verified exact roster. A read-only
`check_relay_inbox` diagnostic confirmed the input has an `acknowledge`
array and output has `acknowledged` and `messages` arrays. One observed
message had `delivery_id,message_id,sender,sender_id,kind,channel_id,conversation_id,text`
as strings and `thread_id:null`. No input or output values from that
account, tokens, private paths or message contents are committed here.

The diagnostic **did not establish the actual direct-message kind value,
the precise recipient-side delivery receipt values, or a successful ACK**.
The [official hosted Duet guide](https://agentrelay.com/blog/connect-claude-duet-to-agent-relay)
confirms the shared inbox and per-delivery acknowledgment contract, and warns
that sender/conversation alone is insufficient to associate thread replies.
Thus this adapter processes **top-level direct messages only**. Channel posts,
mentions, threaded replies and malformed or ambiguous messages stay pending.

## Candidate API (not called by the running app)

1. Separately authorize a controlled **top-level DM only** from a verified
   sender to the existing verified recipient. Keep the exact outgoing
   message/delivery IDs, verified sender ID/name and unique exact marker in
   memory, not in logs. On that same recipient connection, read without ACK.
   `proveHostedDirectMessage(raw,binding,expected)` requires an exact
   single match of the controlled message and returns only binding +
   its observed categorical kind. Never feed any other message to the proof.
2. Before a controlled ACK test, first stage that exact message in the explicitly
   designated existing coordinator using the locked, idempotent durable sink
   and user-approved mapping. If the sink is active, archived or otherwise
   not available, do not ACK. Only after durability and explicit permission,
   call the advertised tool with `{acknowledge:[deliveryId]}`. Require an
   exact successful single-ID receipt. `proveHostedAcknowledgement`
   recognizes an exact string ID or single-field delivery-ID object only;
   other shapes are rejected until independently verified. If a call fails or
   disconnects, do not claim acknowledgment or blindly retry.
3. Persist proofs in the local trusted app configuration (not external messages,
   repo or public UI data); bind to the OAuth workspace and exact registered
   agent ID. A replacement identity invalidates the proofs. A local user must
   explicitly opt into `notes-only` for each sender ID and chosen existing
   project's coordinator. Multiple projects for the same sender are rejected;
   never route by title, free text, or a sender's request. A UI must display
   sender, project, route, scope, disconnect and stop controls before enabling.
4. `createScopedHostedReceiver` joins the verified adapter to the existing
   coordinator inbox kernel, using a local atomic ledger and the trusted
   existing coordinator sink. It neither starts polling at construction nor
   performs inference. The host must instantiate one worker per verified
   connector, ensure one exclusive writer for its ledger, and pass a fresh
   consent reader, exact coordinator resolver and locked session sink. Start
   only after both wire proof and user opt-in; stop on disconnect, identity
   change or consent revocation. The worker's conservative local cadence is
   60s (existing kernel, backoff on failure); this is **polling while Noctan is
   running**, not official webhook/wake-up or a claimed SLA. No ACK before
   the durable note, and repeat reads do not duplicate that note. No auto AI,
   no auto replies, no new session or project, no credit usage.

## Remaining runtime activation blockers

* Confirm categorical nonce match and receipt with the actual authorized Noctan
  hosted MCP session, with no disclosure of message content or credentials.
* UI/host wiring, explicit local consent persistence, exclusive worker
  lifecycle and verified durable receipt test remain separate from this
  candidate. There is deliberately no new API endpoint, start call, timer
  or live message handling in the current product. Existing connection,
  manual tools and disconnect behavior unchanged.
* A paging/retention/rate-limit guarantee for hosted MCP was not found; unknown
  or unapproved messages remain pending and can occupy the bounded page.
  Do not acknowledge them just to clear a page.
