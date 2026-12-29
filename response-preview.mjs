// A preview is transient, never appended to persisted chat or model context.
export const QUICK_REPLY_GUIDANCE = "\nWhen the user assigns work requiring time or tools, briefly acknowledge the concrete request in their language before using tools when possible, then continue the work in the same turn. Do not claim work has started or completed before it has, and do not add acknowledgments to simple direct answers.";

export function safeStreamingPreview(raw, redact, known = []) {
  const text = String(raw || "");
  // Hold the unfinished trailing token and any Bearer prefix until the
  // following token completes. A key split across provider chunks must not
  // escape the same redactor used for complete responses.
  let end = text.length;
  // Configured exact values may contain whitespace. Hold every incomplete
  // matching suffix, even when the token boundary would expose it.
  for (const secret of known) {
    if (typeof secret !== "string" || secret.length < 8) continue;
    for (let length = Math.min(secret.length - 1, text.length); length > 0; length--) {
      if (text.endsWith(secret.slice(0, length))) {
        end = Math.min(end, text.length - length);
        break;
      }
    }
  }
  const safe = redact(text.slice(0, end));
  let tokenEnd = safe.search(/\S+$/u);
  if (tokenEnd < 0) tokenEnd = safe.length;
  const bearer = safe.slice(0, tokenEnd).match(/\bBearer\s*$/i);
  if (bearer) tokenEnd = Math.min(tokenEnd, bearer.index);
  return safe.slice(0, tokenEnd);
}

export function createTextPreview({ emit, redact, known, now = Date.now, interval = 80 }) {
  let last = "", lastAt = -Infinity;
  return {
    update(text) {
      const safe = safeStreamingPreview(text, redact, known());
      if (!safe || safe === last || (last && now() - lastAt < interval)) return;
      last = safe;
      lastAt = now();
      emit(safe);
    },
    reset() { last = ""; lastAt = -Infinity; },
  };
}

// Only top-level rendered text, never hidden thinking or child tool streams.
export function createClaudeTextPreview(update) {
  const blocks = new Map();
  return function consume(message) {
    if (message?.type !== "stream_event" || message.agent_id || message.parent_tool_use_id) return false;
    const event = message.event;
    if (event?.type === "message_start") blocks.clear();
    if (event?.type === "content_block_start" && event.content_block?.type === "text") {
      blocks.set(event.index, String(event.content_block.text || ""));
    }
    if (event?.type === "content_block_delta" && event.delta?.type === "text_delta" && blocks.has(event.index)) {
      blocks.set(event.index, blocks.get(event.index) + String(event.delta.text || ""));
      update([...blocks.values()].join("\n"));
    }
    return true;
  };
}
