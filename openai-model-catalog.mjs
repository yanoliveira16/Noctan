import { createHash } from "node:crypto";

const ENDPOINT = "https://api.openai.com/v1/models";
const TTL_MS = 5 * 60_000;
// /models provides identifiers, not capability flags. Prefer reasoning/text
// families plausible for Responses + tools; explicit custom IDs remain possible.
export function isChatModel(id) {
  return typeof id === "string" && id.length <= 120 &&
    /^[a-zA-Z0-9._:-]+$/.test(id) &&
    /^(?:gpt-(?:[5-9]|[1-9]\d+)(?:[.-]|$)|o[1-9](?:[.-]|$))/.test(id) &&
    !/(?:^|-)(?:audio|realtime|transcribe|tts|image|embedding|moderation|search|deep-research|computer-use|instruct|chat)(?:-|$)/i.test(id);
}
export function selectChatModels(rows, now = Date.now()) {
  const ids = new Set();
  for (const row of rows) {
    if (!isChatModel(row?.id)) continue;
    const date = row.shutdown_date;
    if (date != null && Number.isFinite(Date.parse(date)) && Date.parse(date) <= now) continue;
    ids.add(row.id);
  }
  return [...ids].sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
}
export function createModelCatalog({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  let entry = null, pending = null, generation = 0;
  const unavailable = status => ({ models: [], source: "unavailable", status });
  async function fetchAll(apiKey) {
    const signal = AbortSignal.timeout(10000);
    const rows = [];
    let cursor = "";
    for (let i = 0; i < 20; i++) {
      const url = new URL(ENDPOINT);
      url.searchParams.set("limit", "100");
      if (cursor) url.searchParams.set("after", cursor);
      const res = await fetchImpl(url, {
        headers: { Authorization: "Bearer " + apiKey, Accept: "application/json" },
        redirect: "error", signal,
      });
      if (!res.ok) {
        const error = Error("model catalog unavailable");
        error.status = res.status;
        throw error;
      }
      const page = await res.json();
      if (!Array.isArray(page?.data)) throw Error("invalid model catalog");
      rows.push(...page.data);
      if (!page.has_more) return selectChatModels(rows, now());
      if (typeof page.last_id !== "string" || !page.last_id || page.last_id === cursor) throw Error("invalid model cursor");
      cursor = page.last_id;
    }
    throw Error("model catalog pagination limit");
  }
  return {
    clear() { generation++; entry = null; pending = null; },
    async list(apiKey, { force = false } = {}) {
      if (!apiKey) { this.clear(); return unavailable("no-key"); }
      const key = createHash("sha256").update(apiKey).digest("hex");
      if ((entry && entry.key !== key) || (pending && pending.key !== key)) this.clear();
      if (pending?.key === key) return pending.promise;
      if (!force && entry?.key === key && now() - entry.at < TTL_MS)
        return { models: entry.models.slice(), source: "cache", status: "ok" };
      const token = generation;
      const promise = (async () => {
        try {
          const models = await fetchAll(apiKey);
          if (generation !== token) return unavailable("key-changed");
          entry = { key, models, at: now() };
          return { models: models.slice(), source: "api", status: "ok" };
        } catch (error) {
          if (generation !== token) return unavailable("key-changed");
          if ([401, 403].includes(error.status)) {
            entry = null;
            return unavailable("access-denied");
          }
          return entry?.key === key
            ? { models: entry.models.slice(), source: "stale", status: "network-error" }
            : unavailable("network-error");
        } finally {
          if (pending?.token === token) pending = null;
        }
      })();
      pending = { key, token, promise };
      return promise;
    },
  };
}
