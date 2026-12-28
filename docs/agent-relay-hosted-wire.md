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

## Candidate lifecycle (default OFF)

1. Separately authorize a controlled **top-level DM only** from a verified
   sender to the existing verified recipient. Keep the exact outgoing
   message/delivery IDs, verified sender ID/name and unique exact marker in
   memory, not in logs. On that same recipient connection, read without ACK.
   `proveHostedDirectMessage(raw,binding,expected)` requires an exact
   single match of the controlled message and returns only binding +
   its observed explicitly direct categorical kind. Generic message kinds are rejected,
   even when the nonce matches; a generic discriminator cannot safely separate channels. Never feed any other message to the proof.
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
   never route by title, free text, or a sender's request. The local connector modal now displays the sender, project, routes, scope,
   explicit calibration/consent checkboxes, disconnect and stop-all controls.
4. `createScopedHostedReceiver` joins the verified adapter to the existing
   coordinator inbox kernel, using a local atomic ledger and the trusted
   existing coordinator sink. It neither starts polling at construction nor
   performs inference. The normal single-port Noctan server instantiates one worker, using separate
   app-owned atomic settings and ledger files, a fresh consent reader, exact
   coordinator resolver and locked session sink. Start only after both wire
   proof and user opt-in; stop on disconnect, identity change or consent
   revocation. An already-calibrated connection may add another unambiguous
   sender/project route with separate opt-in; changing consent invalidates
   in-flight operations. Update/disable is serialized and awaits any old poll.
   Boot is fail-closed: persisted wire proof can be reused with the same binding,
   but each sender/project route needs fresh explicit local consent before
   delivery restarts. Reconfirming one route does not activate other old routes. The worker's conservative local cadence is
   60s (existing kernel, backoff on failure); this is **polling while Noctan is
   running**, not official webhook/wake-up or a claimed SLA. No ACK before
   the durable note, and repeat reads do not duplicate that note. No auto AI,
   no auto replies, no new session or project, no credit usage.

## User procedure and remaining real-runtime validation

* Confirm categorical nonce match and receipt with the actual authorized Noctan
  hosted MCP session, with no disclosure of message content or credentials.
* In a future installed candidate, open Conectores → Agent Relay. Choose a project whose existing coordinator and connected workspace appear in the selector. Enter the authorized sender's exact roster ID and name/address. For the first calibration, enter ONLY the controlled DM receipt IDs and exact marker, confirm both checkboxes, and click Verificar e ativar rota. The host matches exactly one DM, checks its sender roster, writes the notice durably, then attempts one controlled ACK. If the receipt doesn't confirm the exact ID, no polling starts. Do not re-use an uncertain receipt; send a fresh authorized test if necessary.
* The app persists only proof/consent and dedup metadata in local files; no nonce or credentials in settings. The calibration notice itself is visible only in the authorized existing coordinator. Disconnect/Desativar todas as rotas stops the worker. If writing revocation fails (disk full, permissions), the running worker is still stopped and the server reports `relay-revocation-save-failed`; the old file may remain. On any boot, old consent does not start polling. The user must confirm each route individually; a same-identity wire proof avoids repeating the nonce. Manual OAuth reconnect alone does not start receiving. No automatic AI or outbound send.
* Actual end-to-end calibration, real provider ACK receipt and future Windows package remain unverified. 74 selected local Node regression tests passed LF and CRLF; the full application suite and production install were not run for this draft. This change is not a release.
* A paging/retention/rate-limit guarantee for hosted MCP was not found; unknown
  or unapproved messages remain pending and can occupy the bounded page.
  Do not acknowledge them just to clear a page.
