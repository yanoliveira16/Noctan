import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("active Claude session accepts additive live steering", () => {
  assert.match(server, /path === "\/api\/follow-up"/);
  assert.match(server, /streamInput\(one\(\)\)/);
  assert.match(server, /priority: "now"/);
  assert.match(server, /origin: \{ kind: "human" \}/);
  assert.match(server, /steeringText/);
  assert.match(app, /state\.running \|\| state\.remoteRunning/);
  assert.match(app, /request\("\/api\/follow-up"/);
});

test("live follow-up starts next assistant text in a new bubble", () => {
  assert.match(app, /assistantSegmentEpoch \+= 1/);
  assert.match(app, /assistantSegmentSeen !== assistantSegmentEpoch/);
  assert.match(server, /segmentBreakRequested: false/);
  assert.match(server, /running\.segmentBreakRequested = true/);
  assert.match(server, /liveRun\.segmentStart = finalText\.length/);
});

test("editing a user message branches and rebuilds context", () => {
  assert.match(server, /editSessionUserMessage/);
  assert.match(server, /session\.messages = session\.messages\.slice\(0, index \+ 1\)/);
  assert.match(server, /delete session\.claudeSessionId/);
  assert.match(server, /historyForRebuild/);
  assert.match(app, /editReplayIndex/);
});

test("unexpected exit is checkpointed and resumed without duplicating user prompt", () => {
  assert.match(server, /s\.inFlight = \{/);
  assert.match(server, /lastCheckpointAt/);
  assert.match(server, /if \(!replayingEdit && !resumeInterrupted && !agentTargetId\) s\.messages\.push/);
  assert.match(server, /opts\.resume = s\.claudeSessionId/);
  assert.match(server, /crashResumePrompt/);
  assert.match(server, /delete s\.inFlight/);
  assert.match(app, /resumeInterruptedRun/);
});

test("new chat works during a run and leaves it running in background", () => {
  const start = app.indexOf("function newSession(");
  assert.ok(start >= 0);
  const block = app.slice(start, app.indexOf("let assistantSegmentEpoch", start));
  assert.doesNotMatch(block, /if \(state\.running\) return/);
  assert.match(block, /detachRun\(\)/);
  assert.doesNotMatch(app.slice(app.indexOf("function detachRun()"), app.indexOf("function newSession(")), /runAbort\?\.abort/);
  assert.match(app, /if \(s\.liveActive\)/);
});

test("background active session appends only unrendered persisted messages", async () => {
  const helpers = app.slice(app.indexOf("function historySignature"), app.indexOf("async function loadSession(id)"));
  assert.ok(helpers);
  const original = { id: "A", title: "Chat", updatedAt: "1", messages: [{ role: "user", text: "start" }], liveActive: true };
  const next = { ...original, updatedAt: "2", messages: [...original.messages, { role: "assistant", text: "answer" }] };
  const rows = [{ role: "user", text: "start" }], timers = [], requests = [next, next, { ...next, liveActive: false }];
  const state = { current: "A", running: false, remoteRunning: false, renderedCounts: new Map(), agents: [], sessions: [original] };
  const chat = { scrollTop: 0, scrollHeight: 200, clientHeight: 200, querySelectorAll: () => [] };
  const ui = { chat, cancel: {}, conversationTitle: {}, runStatus: {} };
  const api = new Function("state", "$", "message", "request", "setTimeout", "show", "ensureLiveRunMeta", "restoreLiveProgress", "renderProgressTasks", "syncLiveSnapshot", "updateCost", "sessionPrompts", "endProgress",
    "let viewEpoch=1,promptHistoryIndex=-1,sentPrompts=[],progressUI=null;\n" + helpers +
    "\nreturn {rememberHistory,followRemoteSession};")(
    state, id => ui[id], (role, text) => rows.push({ role, text }),
    async path => { assert.equal(path, "/api/sessions/A"); return requests.shift(); },
    (fn, delay) => timers.push({ fn, delay }), () => {}, () => ({}), () => {}, () => {}, () => {}, () => {}, () => [], () => {});
  api.rememberHistory(original, "A");
  api.followRemoteSession(original, "A", 1);
  assert.equal(timers[0].delay, 3000);
  await timers.shift().fn();
  assert.equal(timers[0].delay, 1500);
  assert.deepEqual(rows.map(r => r.text), ["start", "answer"]);
  await timers.shift().fn();
  assert.deepEqual(rows.map(r => r.text), ["start", "answer"]);
  assert.equal(state.renderedCounts.get("A"), 2);
  await timers.shift().fn();
  assert.equal(state.remoteRunning, false);
  assert.equal(timers.length, 0);
});

test("new chat is independent from the current conversation session", () => {
  const start = app.indexOf("function newSession(");
  assert.ok(start >= 0);
  const block = app.slice(start, app.indexOf("let assistantSegmentEpoch", start));
  assert.match(block, /state\.current = null/);
  assert.match(block, /state\.remoteRunning = false/);
  assert.match(block, /state\.resumeInterrupted = false/);
  assert.match(block, /state\.editReplayIndex = null/);
  assert.doesNotMatch(block, /claudeSessionId/);
});

test("send preflights liveActive and converts run races into follow-up for the captured session", () => {
  assert.match(app, /const targetSessionId = state\.current/);
  assert.match(app, /request\("\/api\/sessions\/" \+ encodeURIComponent\(targetSessionId\)\)/);
  assert.match(app, /if \(viewEpoch !== sendingEpoch \|\| state.current !== targetSessionId\) return/);
  assert.match(app, /response\.status === 409 && targetSessionId/);
  assert.match(app, /sessionId: targetSessionId/);
});

test("switching conversations isolates rendering by session while preserving the live stream", () => {
  const predicate = app.match(/const ownsView = \(\) => streamSessionId \?[^;]+;/)?.[0];
  assert.ok(predicate);
  const owns = new Function("streamSessionId", "state", "viewEpoch", "sendViewEpoch", predicate + "\nreturn ownsView();");
  assert.equal(owns("A", {current:"A"}, 2, 1), true);
  assert.equal(owns("A", {current:"B"}, 2, 1), false);
  assert.equal(owns(null, {current:null}, 1, 1), true);
  assert.equal(owns(null, {current:null}, 2, 1), false);
  assert.match(app, /if \(!ownsView\(\)\) continue/);
  assert.match(app, /recordLiveRunEvent\(streamSessionId/);
  assert.match(app, /restoreLiveProgress\(id\)/);
  assert.doesNotMatch(app, /const runViewEpoch = viewEpoch/);
});

test("native chrome command is not rewritten to third-party browser MCP", () => {
  assert.match(server, /return "\/chrome"/);
  assert.doesNotMatch(server, /Use a integra.*superpowers-chrome/);
  assert.match(server, /extraArgs: \{ chrome: null \}/);
});

test("switching/opening a chat never auto-resumes an inFlight run", () => {
  const block = app.slice(app.indexOf("async function loadSession"), app.indexOf("function updateCost"));
  assert.doesNotMatch(block, /await resumeInterruptedRun\(s\)/);
  assert.match(block, /renderInterruptedStatus\(s,id,epoch\)/);
  const recoveryView=app.slice(app.indexOf("function renderInterruptedStatus("),app.indexOf("async function loadSession"));
  assert.match(recoveryView, /Execução interrompida — pronta para retomar/);
  assert.match(recoveryView, /Execução antiga preservada — não será retomada automaticamente/);
  assert.match(block, /historyMessage\(m, index\)/);
  const filter = app.slice(app.indexOf("function historyMessage"), app.indexOf("function rememberHistory"));
  assert.ok(filter);
  const rows = [];
  const render = new Function("message", filter + "\nreturn historyMessage;")((...args) => rows.push(args));
  render({ role: "user", text: "Retomar execução interrompida" }, 0);
  render({ role: "user", text: "normal" }, 1);
  assert.deepEqual(rows, [["user", "normal", [], 1,{role:"user",text:"normal"}]]);
});

test("conversation switching preserves the same live stream and elapsed progress", () => {
  assert.match(app, /liveRuns: new Map\(\)/);
  assert.match(app, /function ensureLiveRunMeta\(sessionId\)/);
  assert.match(app, /function restoreLiveProgress\(sessionId\)/);
  assert.match(app, /const ownsView = \(\) => streamSessionId \? state.current === streamSessionId : viewEpoch === sendViewEpoch && !state.current/);
  assert.match(app, /!assistant \|\| !assistant\.isConnected/);
  assert.match(app, /recordLiveRunEvent\(streamSessionId/);
  assert.doesNotMatch(app, /const ownsView = \(\) => viewEpoch === runViewEpoch/);
});

test("brand-new chats attach live metadata after receiving their session id", () => {
  assert.match(app, /if \(!state\.liveRuns\.has\(streamSessionId\)\)/);
  assert.match(app, /startedAt: progressStarted \|\| Date\.now\(\)/);
});

test("follow-up text always starts a new assistant bubble after the user message", () => {
  assert.match(app, /const segmentChanged = assistantSegmentSeen !== assistantSegmentEpoch/);
  assert.match(app, /const existing = segmentChanged \? null :/);
  assert.match(app, /assistant = existing || message("assistant", "")/);
});
