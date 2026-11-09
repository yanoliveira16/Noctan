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

test("both OpenAI and Claude receive the embedded PC Controller", () => {
  const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(server, /mcpServers:\s*\{\s*"pc-controller": embeddedPcControllerDefinition\(\)\s*\}/);
  assert.match(server, /opts\.mcpServers = await runtimeMcpServers\(\)/);
});
