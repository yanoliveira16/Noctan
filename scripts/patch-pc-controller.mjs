// The embedded PC Controller runs from inside app.asar (its dependencies only exist there), so its
// logs/, screenshots/ and browser-profiles/ would land inside the archive, which is a file: `ps` and
// `start_ps` failed with "ENOTDIR, not a directory" (2026-11-09). Point those folders at MCP_DATA_DIR
// (Noctan's data folder) or, without it, at the unpacked copy next to the archive. Idempotent.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = fileURLToPath(new URL("../node_modules/mcp-chatgpt-full-pc-dev/src/core/paths.mjs", import.meta.url));
const MARK = "// noctan: writable folders outside app.asar";

if (!existsSync(file)) {
  console.log("patch-pc-controller: PC Controller not installed, nothing to patch");
} else {
  let text = readFileSync(file, "utf8");
  if (text.includes(MARK)) {
    console.log("patch-pc-controller: already patched");
  } else {
    const before = text;
    text = text.replace(
      'export const LOG_DIR = path.join(ROOT_DIR, "logs");',
      `${MARK}\nconst DATA_DIR = process.env.MCP_DATA_DIR || ROOT_DIR.replace(/([\\\\/])app\\.asar(?=[\\\\/]|$)/, "$1app.asar.unpacked");\nexport const LOG_DIR = path.join(DATA_DIR, "logs");`,
    );
    text = text.replace('path.join(ROOT_DIR, "screenshots")', 'path.join(DATA_DIR, "screenshots")');
    text = text.replace('path.join(ROOT_DIR, "browser-profiles")', 'path.join(DATA_DIR, "browser-profiles")');
    if (text === before || (text.match(/DATA_DIR, "/g) || []).length !== 3)
      throw Error("patch-pc-controller: paths.mjs changed upstream, update scripts/patch-pc-controller.mjs");
    writeFileSync(file, text);
    console.log("patch-pc-controller: patched", file);
  }
}
