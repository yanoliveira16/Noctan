import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isRelayNotice } from "../relay-coordinator-notice.mjs";
import { isProjectWorker } from "../project-coordinator.mjs";
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const server = read("server.mjs");
const app = read("public/app.js");
const html = read("public/index.html");
const css = read("public/style.css");
const mobile = read("mobile/android/app/src/main/assets/index.html");
const gateway = read("mobile-gateway.mjs");

test("live subagents accept direct user messages through their own route", () => {
  assert.match(server, /async function pushAgentFollowUp\(sessionId, agentId, prompt\)/);
  assert.match(server, /addSessionAgentEvent\(agent, "user", text, \{ source: "user" \}\)/);
  assert.match(server, /\/\^\\\/api\\\/sessions\\\/\(\[\^\/\]\+\)\\\/agents\\\/\(\[\^\/\]\+\)\\\/messages\$\//);
  assert.match(server, /await pushAgentFollowUp\(/);
  assert.match(server, /running\.query\.streamInput\(one\(\)\)/);
});

test("agent-targeted runs stay out of the main chat and resume as agent runs", () => {
  assert.match(server, /let agentTargetId = typeof body\.agentTargetId === "string"/);
  assert.match(server, /resumeInterrupted && s\.inFlight\?\.kind === "agent"/);
  assert.match(server, /kind: agentTargetId \? "agent" : "main"/);
  assert.match(server, /agentId: agentTargetId \|\| null/);
  assert.match(server, /if \(!replayingEdit && !resumeInterrupted && !agentTargetId\) s\.messages\.push/);
  assert.match(server, /if \(agentTargetId\) return;/);
  assert.match(server, /m\.type === "assistant" && !m\.agent_id && !agentTargetId/);
  assert.match(server, /else if \(block\.type === "thinking"\) addSessionAgentEvent\(agent, "thinking"/);
});

test("subagent conversations are backfilled from the Claude transcript", () => {
  for (const name of ["textBlocks", "claudeTranscriptFor", "parseJsonLines", "agentDefinitionsFromMain", "backfillSessionAgents"])
    assert.match(server, new RegExp(`function ${name}\\(`));
  assert.match(server, /capturedLive: true/);
  assert.match(server, /if \(session\.agents\?\.\[id\]\?\.capturedLive\) continue;/);
  assert.match(server, /sessionGetMatch[\s\S]{0,200}backfillSessionAgents\(session\)/);
});

test("interrupted runs are resumed once per boot and never after a billing error", () => {
  assert.match(server, /const BOOT_ID = randomUUID\(\);/);
  assert.match(server, /const bootRecoveryClaims = new Set\(\);/);
  assert.match(server, /bootId: BOOT_ID/);
  assert.match(server, /claim-boot-recovery/);
  assert.match(server, /async function recoverInterruptedSessionsForThisBoot\(\)/);
  assert.match(server, /server\.listen\(PORT, HOST, \(\) => \{[\s\S]{0,200}recoverInterruptedSessionsForThisBoot\(\)/);
  assert.match(server, /function bootRecoveryEligible\(session\)[\s\S]{0,350}!lastRunEndedWithBillingError\(session\)/);
  assert.match(app, /claim-boot-recovery/);
  assert.match(app, /if \(!claim\.claimed\)/);
  assert.match(app, /recoverInterruptedSessionsAtBoot\(\);/);
  assert.match(app, /state\.bootId = d\.bootId/);
});

test("billing/credit failures block automatic resume", () => {
  const pattern = server.match(/const BILLING_ERROR_PATTERN = (\/.+\/i);/)[1];
  const source = server.match(/function lastRunEndedWithBillingError\(session\) \{[\s\S]*?\n\}/)[0];
  const lastRunEndedWithBillingError = new Function("isRelayNotice", `const BILLING_ERROR_PATTERN = ${pattern}; return (${source});`)(isRelayNotice);
  const user = { role: "user", text: "faça" };
  assert.equal(lastRunEndedWithBillingError({ messages: [user, { role: "system", text: "Erro: Credit balance is too low" }] }), true);
  assert.equal(lastRunEndedWithBillingError({ messages: [user, { role: "system", text: "You have reached your usage limits" }, { role: "assistant", text: "" }] }), true);
  assert.equal(lastRunEndedWithBillingError({ messages: [{ role: "system", text: "Credit balance is too low" }, user] }), false);
  assert.equal(lastRunEndedWithBillingError({ messages: [user, { role: "system", text: "Erro: rede caiu" }] }), false);
  assert.equal(lastRunEndedWithBillingError({}), false);
  const relayNotice = {role:"system",kind:"relay-notice",text:"Credit balance is too low"};
  assert.equal(lastRunEndedWithBillingError({messages:[user, relayNotice]}), false);
  assert.equal(lastRunEndedWithBillingError({messages:[user, {role:"system",text:"Credit balance is too low"}, {...relayNotice,text:"peer note"}]}), true);
});

test("desktop agents panel has a composer and resizable columns", () => {
  assert.match(app, /async function sendAgentMessage\(agentId, prompt\)/);
  assert.match(app, /agentTargetId: agentId/);
  assert.match(app, /\/agents\/\$\{encodeURIComponent\(agentId\)\}\/messages/);
  assert.match(app, /composer\.className="agentComposer"/);
  assert.match(app, /function installHorizontalResize\(/);
  assert.match(html, /id="agentsResize"/);
  assert.match(html, /id="agentListResize"/);
  assert.match(css, /\.agentsResize\{/);
  assert.match(css, /\.agentListResize\{/);
  assert.match(css, /\.agentComposer\{/);
});

test("Android mirrors the agent direct chat through the authenticated gateway", () => {
  assert.match(mobile, /async function sendAgentMessage\(agentId,prompt\)/);
  assert.match(mobile, /agentTargetId:agentId/);
  assert.match(mobile, /"\/agents\/"\+encodeURIComponent\(agentId\)\+"\/messages"/);
  assert.match(mobile, /composer\.className="agentComposer"/);
  assert.match(gateway, /agents\\\/\[\^\/\]\+\\\/messages\$\/\.test\(path\)/);
});

test("boot recovery skips runs interrupted long ago", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(source, /BOOT_RECOVERY_MAX_AGE_MS/);
  assert.match(source, /inFlightIsRecent\(session\) && !active\.has/);
});

test("boot recovery ignores legacy records without deleting them; only new checkpoints may automatically resume",()=>{
  const start=server.indexOf("const BOOT_RECOVERY_MAX_AGE_MS");
  const end=server.indexOf("function send(res, type, data)",start);
  assert.ok(start>=0&&end>start);
  const active=new Set(),bootRecoveryClaims=new Set();
  const pattern=server.match(/const BILLING_ERROR_PATTERN = (\/.+\/i);/)[1];
  const billingSource=server.match(/function lastRunEndedWithBillingError\(session\) \{[\s\S]*?\n\}/)[0];
  const billing=new Function("isRelayNotice",`const BILLING_ERROR_PATTERN = ${pattern}; return (${billingSource});`)(isRelayNotice);
  const eligible=new Function("isProjectWorker","active","bootRecoveryClaims","lastRunEndedWithBillingError",server.slice(start,end)+"\nreturn bootRecoveryEligible;")(isProjectWorker,active,bootRecoveryClaims,billing);
  const now=new Date().toISOString(), old=new Date(Date.now()-7*3600000).toISOString();
  const legacy=[0,1,2].map(i=>({id:"legacy-"+i,updatedAt:now,inFlight:{lastCheckpointAt:now},messages:[{role:"assistant",text:"partial or complete",costUsd:0.02}]}));
  const before=JSON.stringify(legacy);for(const session of legacy)assert.equal(eligible(session),false);assert.equal(JSON.stringify(legacy),before);
  const fresh={id:"new",updatedAt:now,inFlight:{lastCheckpointAt:now,bootRecoveryVersion:1},messages:[]};
  assert.equal(eligible(fresh),true);
  assert.equal(eligible({...fresh,projectRole:"worker",projectResumeAllowed:false}),false);
  assert.equal(eligible({...fresh,projectRole:"worker",projectResumeAllowed:true}),true);
  assert.equal(eligible({...fresh,inFlight:null,messages:[{role:"assistant",text:"done",costUsd:0.2}]}),false);
  assert.equal(eligible({...fresh,inFlight:{lastCheckpointAt:old,bootRecoveryVersion:1}}),false);
  assert.equal(eligible({...fresh,messages:[{role:"system",text:"credit balance is too low"}]}),false);
  active.add(fresh.id);assert.equal(eligible(fresh),false);active.clear();
  bootRecoveryClaims.add(fresh.id);assert.equal(eligible(fresh),false);
  assert.match(server,/s\.inFlight = \{[\s\S]{0,300}bootRecoveryVersion: 1,/);
  assert.match(app,/session\.inFlight\?\.bootRecoveryVersion===1&&!session\.liveActive/);
});
test("manual resume of a legacy checkpoint is explicit, visible, confirmed, never auto-started on render or wrong chat",async()=>{
  const start=app.indexOf("function renderInterruptedStatus("),end=app.indexOf("async function loadSession(id)",start);
  assert.ok(start>=0&&end>start);
  const session={id:"old",inFlight:{lastCheckpointAt:"recent"}};
  const state={current:"old",running:false,remoteRunning:false,loadingSession:false};
  const status={textContent:"",append(_space,b){this.button=b;}},prompt={disabled:false};
  let confirm=false, started=0,epoch=1;
  const render=new Function("state","$","document","window","resumeInterruptedRun","note","viewEpoch",app.slice(start,end)+"\nreturn renderInterruptedStatus;")(
    state,id=>id==="runStatus"?status:prompt,{createElement:()=>({disabled:false})},{confirm:()=>confirm},async()=>started++,()=>{},epoch);
  render(session,"old",epoch);assert.match(status.textContent,/não será retomada automaticamente/);assert.equal(started,0);
  await status.button.onclick();assert.equal(started,0);confirm=true;
  state.current="other";await status.button.onclick();assert.equal(started,0);state.current="old";
  await status.button.onclick();assert.equal(started,1);
  assert.match(app,/if \(s\.inFlight && !state\.running\) renderInterruptedStatus\(s,id,epoch\)/);
});

test("explicit manual resume bypasses only boot claim, uses saved provider and never clears composer via send()",async()=>{
  const start=app.indexOf("async function resumeInterruptedRun("),end=app.indexOf("async function recoverInterruptedSessionAtBoot(",start);
  const called=[];const session={id:"old",provider:"openai",inFlight:{provider:"openai"}};
  const resume=new Function("state","recoverInterruptedSessionAtBoot","show","endProgress","$",app.slice(start,end)+"\nreturn resumeInterruptedRun;")(
    {current:"old",running:false,remoteRunning:false},async(...args)=>called.push(args),()=>{},()=>{},()=>({value:"draft"}));
  await resume(session);assert.deepEqual(called,[[session,true]]);
  assert.doesNotMatch(app.slice(start,end),/await send\(\)|state\.resumeInterrupted\s*=/);
  const recovery=app.slice(end,app.indexOf("function recoverInterruptedSessionsAtBoot(",end));
  assert.match(recovery,/if\(!manual\) \{[\s\S]*?claim-boot-recovery/);
  assert.match(recovery,/provider: session\.provider \|\| session\.inFlight\?\.provider \|\| "anthropic"/);
});
