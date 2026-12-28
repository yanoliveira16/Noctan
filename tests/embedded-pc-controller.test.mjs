import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  embeddedPcControllerDefinition,
  embeddedPcControllerEntry,
  withEmbeddedPcController,
} from "../embedded-pc-controller.mjs";

test("Noctan ships a runnable PC Controller entrypoint", () => {
  assert.ok(existsSync(embeddedPcControllerEntry()));
  const definition = embeddedPcControllerDefinition();
  assert.equal(definition.command, process.execPath);
  assert.deepEqual(definition.args, [embeddedPcControllerEntry()]);
  assert.equal(definition.env.NOCTAN_EMBEDDED_PC_CONTROLLER, "1");
});

test("PC Controller writes its folders outside app.asar (ps failed with ENOTDIR)", async () => {
  const paths = readFileSync(new URL("../node_modules/mcp-chatgpt-full-pc-dev/src/core/paths.mjs", import.meta.url), "utf8");
  assert.match(paths, /noctan: writable folders outside app\.asar/, "run: node scripts/patch-pc-controller.mjs");
  const definition = embeddedPcControllerDefinition();
  assert.match(definition.env.MCP_DATA_DIR, /pc-controller$/);
  const rootToData = (root) => root.replace(/([\\/])app\.asar(?=[\\/]|$)/, "$1app.asar.unpacked");
  assert.equal(rootToData("C:\\N\\resources\\app.asar\\node_modules\\pc"), "C:\\N\\resources\\app.asar.unpacked\\node_modules\\pc");
  assert.equal(rootToData("/A/Noctan.app/Contents/Resources/app.asar/node_modules/pc"), "/A/Noctan.app/Contents/Resources/app.asar.unpacked/node_modules/pc");
  assert.equal(rootToData("C:\\dev\\noctan\\node_modules\\pc"), "C:\\dev\\noctan\\node_modules\\pc");
  const data = join(tmpdir(), "noctan-pc");
  process.env.MCP_DATA_DIR = data;
  const { LOG_DIR, SCREENSHOT_DIR, BROWSER_PROFILE_DIR } = await import("../node_modules/mcp-chatgpt-full-pc-dev/src/core/paths.mjs");
  assert.deepEqual([LOG_DIR, SCREENSHOT_DIR, BROWSER_PROFILE_DIR], ["logs", "screenshots", "browser-profiles"].map((d) => join(data, d)));
});

test("embedded PC Controller replaces stale external definitions", () => {
  const merged = withEmbeddedPcController({
    github: { url: "https://example.test/mcp" },
    "pc-controller": { command: "C:/missing/node.exe" },
  });
  assert.equal(merged.github.url, "https://example.test/mcp");
  assert.equal(merged["pc-controller"].command, process.execPath);
});

test("both OpenAI and Claude receive embedded PC Controller with or without Relay", async () => {
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  // Evaluate the actual definitions handed to each provider, not a hardcoded
  // reproduction. An optional connector must not displace the local controller.
  const openai = server.match(/await runOpenAI\(\{[\s\S]*?mcpServers:\s*(\{[^{}]*\})/);
  assert.ok(openai, "OpenAI passes MCP definitions");
  assert.match(server, /opts\.mcpServers = await runtimeMcpServers\(\)/);
  const claude = server.match(/async function runtimeMcpServers\(\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(claude, "Claude builds the MCP definitions");
  const configured = {github:{url:"https://example.test/mcp"}, "pc-controller":{command:"stale-controller"}};
  const relay = {agent_relay:{type:"http",url:"http://127.0.0.1:4177/api/connectors/agent-relay/mcp"}};
  for (const relayDefinitions of [{},relay]) {
    const relayDefinition = () => relayDefinitions;
    const openaiServers = new Function("embeddedPcControllerDefinition", "relayDefinition", `return (${openai[1]});`)(embeddedPcControllerDefinition, relayDefinition);
    const getClaude = new Function("withEmbeddedPcController", "mergeMcpConfigs", "config", "relayDefinition", `return async function(){${claude[1]}};`)(
      withEmbeddedPcController, async () => configured, {mcpConfigPaths:[]}, relayDefinition);
    const claudeServers = await getClaude();
    for (const definitions of [openaiServers,claudeServers]) {
      assert.equal(definitions["pc-controller"].command,process.execPath);
      assert.deepEqual(definitions["pc-controller"].args,[embeddedPcControllerEntry()]);
      assert.equal(definitions["pc-controller"].env.NOCTAN_EMBEDDED_PC_CONTROLLER,"1");
      assert.deepEqual(definitions.agent_relay,relayDefinitions.agent_relay);
    }
    assert.deepEqual(claudeServers.github,configured.github);
  }
});
