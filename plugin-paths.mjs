import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";

// The SDK wants each plugin's ROOT folder (the parent of `.claude-plugin/`).
export function pluginRoot(path) {
  if (!path) return null;
  let p = resolve(String(path));
  if (basename(p) === "plugin.json") p = dirname(p);
  if (basename(p) === ".claude-plugin") p = dirname(p);
  const manifest = existsSync(join(p, ".claude-plugin", "plugin.json")) || existsSync(join(p, "plugin.json"));
  return manifest ? p : null;
}

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")); } catch { return null; }
}

function mtime(path) {
  try { return statSync(path).mtimeMs; } catch { return 0; }
}

function samePath(a, b) {
  const norm = (x) => resolve(String(x || "")).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

// Plugins installed with Claude Code (`/plugin install`), as Claude Code itself
// records them: only the current version of each, and none that is disabled in
// ~/.claude/settings.json. Project-scoped installs count only for that project.
export function installedPluginPaths({ claudeDir, workspace = "" } = {}) {
  const registry = readJson(join(claudeDir, "plugins", "installed_plugins.json"));
  if (!registry?.plugins || typeof registry.plugins !== "object") return null;
  const enabled = readJson(join(claudeDir, "settings.json"))?.enabledPlugins || {};
  const paths = [];
  for (const [name, entries] of Object.entries(registry.plugins)) {
    if (enabled[name] === false) continue;
    const list = (Array.isArray(entries) ? entries : [entries]).filter((entry) =>
      entry?.installPath && (entry.scope !== "project" && entry.scope !== "local" || (workspace && samePath(entry.projectPath, workspace))),
    );
    const latest = list.sort((a, b) => Date.parse(b.lastUpdated || b.installedAt || 0) - Date.parse(a.lastUpdated || a.installedAt || 0))[0];
    const root = latest && pluginRoot(latest.installPath);
    if (root) paths.push(root);
  }
  return paths;
}

// Fallback when there is no registry: scan the cache, newest version per plugin.
export function scanPluginCache(cacheDir) {
  const byPlugin = new Map();
  const walk = (dir, depth) => {
    if (depth > 5) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    const root = pluginRoot(dir);
    if (root) {
      const key = dirname(root);
      const best = byPlugin.get(key);
      if (!best || mtime(root) > mtime(best)) byPlugin.set(key, root);
      return;
    }
    for (const entry of entries)
      if (entry.isDirectory() && entry.name !== "node_modules" && entry.name !== ".git") walk(join(dir, entry.name), depth + 1);
  };
  if (existsSync(cacheDir)) walk(cacheDir, 0);
  return [...byPlugin.values()];
}

// Final list for a run: installed plugins + any plugin folders the user added by
// hand. Old auto-detected entries pointing into the cache (often at a stale
// version or at `.claude-plugin/` itself) are replaced by the registry.
export function resolvePluginPaths({ claudeDir, workspace = "", configured = [] } = {}) {
  const cacheDir = join(claudeDir, "plugins", "cache");
  const inCache = (p) => resolve(p).toLowerCase().startsWith(resolve(cacheDir).toLowerCase() + sep.toLowerCase());
  const installed = installedPluginPaths({ claudeDir, workspace }) ?? scanPluginCache(cacheDir);
  const manual = (Array.isArray(configured) ? configured : [])
    .filter((p) => p && !inCache(p))
    .map(pluginRoot)
    .filter(Boolean);
  const out = [];
  for (const p of [...installed, ...manual]) if (!out.some((q) => samePath(q, p))) out.push(p);
  return out;
}
