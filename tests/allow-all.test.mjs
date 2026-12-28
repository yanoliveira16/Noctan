import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { decideApproval, RELAY_SERVER_NAME } from "../agent-relay-connector.mjs";

const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("approval UI exposes run allow-all and persistent bypass-all", () => {
  assert.match(app, /Permitir tudo/);
  assert.match(app, /Bypass all permissions/);
  assert.match(app, /bypassAll/);
  assert.match(app, /JSON\.stringify\(\{ id, allow, allowAll, bypassAll \}\)/);
});

test("allow-all and bypass-all approve ordinary pending/future tools, never individual Relay", async () => {
  assert.match(server, /autoApproveAll: false/);
  assert.match(server, /active\.delete\(id\)/);
  assert.match(server, /await decideApproval\(\{ approvals, active, input: await readBody\(req\)/);
  assert.match(server, /config\.bypassAllPermissions = true;\s*await saveJson\(CONFIG, config\)/);
  assert.equal(server.split("sessionId: id, individual,").length - 1, 2);

  // Evaluate the actual guard used before creating an approval by both engines.
  const prefix = server.match(/const relayTool = ([\s\S]*?);\nconst defaults =/);
  assert.ok(prefix, "Relay name classifier is present");
  const relayTool = new Function("RELAY_SERVER_NAME", `return (${prefix[1]});`)(RELAY_SERVER_NAME);
  const guards = [...server.matchAll(/if \((!relayTool\(toolName\) && \(config\.bypassAllPermissions \|\| active\.get\(id\)\?\.autoApproveAll\))\)/g)];
  assert.equal(guards.length, 2, "both GPT and Claude use this gate");
  const canAuto = new Function("relayTool", "toolName", "config", "active", "id", `return ${guards[0][1]};`);
  const approvals = new Map(), active = new Map([["s1", {autoApproveAll:false}], ["s2", {autoApproveAll:false}]]);
  const decisions = [], config = {bypassAllPermissions:false};
  let saves = 0;
  const add = (id, sessionId, individual=false) =>
    approvals.set(id, {sessionId, individual, decide(allow) { decisions.push([id,allow]); approvals.delete(id); }});
  const decide = input => decideApproval({approvals, active, input, persistBypass: async () => { config.bypassAllPermissions=true; saves++; }});
  add("ordinary","s1"); add("same","s1"); add("other","s2"); add("relay","s1",true);
  assert.equal((await decide({id:"ordinary",allow:true,allowAll:true})).status,200);
  assert.deepEqual(decisions,[["ordinary",true],["same",true]]);
  assert.ok(approvals.has("relay")); assert.ok(approvals.has("other"));
  assert.equal(active.get("s1").autoApproveAll,true);
  assert.equal(active.get("s2").autoApproveAll,false);
  assert.equal(Boolean(canAuto(relayTool,"Read",config,active,"s1")),true);
  assert.equal(Boolean(canAuto(relayTool,"Read",config,active,"s2")),false);
  assert.equal(Boolean(canAuto(relayTool,"agent_relay__send_message",config,active,"s1")),false);
  assert.equal((await decide({id:"relay",allow:true,bypassAll:true})).status,409);
  assert.equal(saves,0); assert.ok(approvals.has("relay"));
  assert.equal((await decide({id:"other",allow:true,bypassAll:true})).status,200);
  assert.equal(saves,1); assert.equal(config.bypassAllPermissions,true);
  assert.equal(Boolean(canAuto(relayTool,"Read",config,active,"s2")),true);
  assert.equal(Boolean(canAuto(relayTool,"mcp__agent_relay__list_agents",config,active,"s2")),false);
  assert.ok(approvals.has("relay"));
  assert.equal((await decide({id:"relay",allow:true})).status,200);
  assert.deepEqual(decisions.at(-1),["relay",true]);
});
