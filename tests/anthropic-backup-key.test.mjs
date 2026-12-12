import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../server.mjs", import.meta.url), "utf8");

// Evaluates the key-switching helpers from server.mjs in isolation.
function loadHelpers() {
  const start = source.indexOf("const BILLING_ERROR_PATTERN");
  const end = source.indexOf("let desktopHandoffHandler");
  const body = source.slice(start, end);
  const env = {};
  const factory = new Function("process", `${body}
    return {
      set(main, backup) { anthropicMainKey = main; anthropicBackupKey = backup; anthropicOnBackup = false; applyAnthropicKey(); },
      switchToBackupAnthropicKey, isBillingFailure,
      get onBackup() { return anthropicOnBackup; },
    };`);
  return { helpers: factory({ env }), env };
}

test("billing failures are recognised in results, synthetic replies and errors", () => {
  const { helpers } = loadHelpers();
  assert.ok(helpers.isBillingFailure({ type: "result", is_error: true, result: "Credit balance is too low" }));
  assert.ok(helpers.isBillingFailure({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "Your credit balance is too low to access the Anthropic API." }] } }));
  assert.ok(helpers.isBillingFailure({ type: "assistant", error: "billing_error", message: { content: [] } }));
  assert.ok(helpers.isBillingFailure(new Error("400 You have reached your specified API usage limits")));
  assert.ok(!helpers.isBillingFailure({ type: "assistant", message: { model: "claude-opus-5-5", content: [{ type: "text", text: "credit balance is too low" }] } }));
  assert.ok(!helpers.isBillingFailure({ type: "result", is_error: false, result: "ok" }));
});

test("main key is used first and the backup only once it runs out", () => {
  const { helpers, env } = loadHelpers();
  helpers.set("sk-ant-main", "sk-ant-backup");
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-main");
  assert.equal(helpers.switchToBackupAnthropicKey(), true);
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-backup");
  assert.ok(helpers.onBackup);
  assert.equal(helpers.switchToBackupAnthropicKey(), false);
});

test("no switch without a distinct backup key; backup alone still works", () => {
  const { helpers, env } = loadHelpers();
  helpers.set("sk-ant-main", null);
  assert.equal(helpers.switchToBackupAnthropicKey(), false);
  helpers.set("sk-ant-same", "sk-ant-same");
  assert.equal(helpers.switchToBackupAnthropicKey(), false);
  helpers.set(null, "sk-ant-backup");
  assert.equal(env.ANTHROPIC_API_KEY, "sk-ant-backup");
});

test("backup key is stored encrypted and never exported to the agent environment", () => {
  assert.match(source, /saveApiKey\(key, BACKUP_SECRET_FILE, "anthropic"\)/);
  assert.doesNotMatch(source, /process\.env\.[A-Z_]*BACKUP/);
});
