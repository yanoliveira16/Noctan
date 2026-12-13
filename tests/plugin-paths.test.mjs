import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginRoot, resolvePluginPaths } from "../plugin-paths.mjs";

function makePlugin(dir) {
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  writeFileSync(join(dir, ".claude-plugin", "plugin.json"), "{}");
  return dir;
}

function claudeHome() {
  const claude = mkdtempSync(join(tmpdir(), "noctan-plugins-"));
  const cache = join(claude, "plugins", "cache", "market");
  const oldPw = makePlugin(join(cache, "playwright", "old"));
  const newPw = makePlugin(join(cache, "playwright", "new"));
  const off = makePlugin(join(cache, "disabled", "1.0.0"));
  const proj = makePlugin(join(cache, "projonly", "1.0.0"));
  writeFileSync(join(claude, "plugins", "installed_plugins.json"), JSON.stringify({
    version: 2,
    plugins: {
      "playwright@market": [
        { scope: "user", installPath: oldPw, lastUpdated: "2026-01-01T00:00:00Z" },
        { scope: "user", installPath: newPw, lastUpdated: "2026-06-01T00:00:00Z" },
      ],
      "disabled@market": [{ scope: "user", installPath: off }],
      "projonly@market": [{ scope: "project", projectPath: "C:/proj", installPath: proj }],
    },
  }));
  writeFileSync(join(claude, "settings.json"), JSON.stringify({ enabledPlugins: { "disabled@market": false } }));
  return { claude, oldPw, newPw, off, proj };
}

test("plugin root is the folder above .claude-plugin", () => {
  const { newPw } = claudeHome();
  assert.equal(pluginRoot(join(newPw, ".claude-plugin")), newPw);
  assert.equal(pluginRoot(join(newPw, ".claude-plugin", "plugin.json")), newPw);
  assert.equal(pluginRoot(newPw), newPw);
  assert.equal(pluginRoot(join(newPw, "nada")), null);
});

test("installed plugins: newest version only, disabled and other-project ones left out", () => {
  const { claude, newPw, proj } = claudeHome();
  assert.deepEqual(resolvePluginPaths({ claudeDir: claude }), [newPw]);
  assert.deepEqual(resolvePluginPaths({ claudeDir: claude, workspace: "C:/proj" }), [newPw, proj]);
});

test("old auto-detected cache paths are replaced; hand-added plugins are kept", () => {
  const { claude, oldPw, newPw } = claudeHome();
  const mine = makePlugin(join(mkdtempSync(join(tmpdir(), "noctan-mine-")), "meu-plugin"));
  const paths = resolvePluginPaths({
    claudeDir: claude,
    configured: [join(oldPw, ".claude-plugin"), join(mine, ".claude-plugin"), "C:/nao/existe"],
  });
  assert.deepEqual(paths, [newPw, mine]);
});

test("without a registry the cache is scanned, newest version per plugin", () => {
  const claude = mkdtempSync(join(tmpdir(), "noctan-noreg-"));
  makePlugin(join(claude, "plugins", "cache", "m", "p", "1"));
  const paths = resolvePluginPaths({ claudeDir: claude });
  assert.equal(paths.length, 1);
  assert.ok(!paths[0].endsWith(".claude-plugin"));
});

test("plugin-paths.mjs is packaged in the installer", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(pkg.build.files.includes("plugin-paths.mjs"));
});

test("connect screen offers ready configs for other local AIs", () => {
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="otherAisConfig"/);
  assert.match(app, /claude mcp add --transport http --scope user noctan/);
  assert.match(app, /\[mcp_servers\.noctan\]/);
  assert.doesNotMatch(html, /\\u00c1/);
});
