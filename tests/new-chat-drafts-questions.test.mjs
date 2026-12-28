import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { decideApproval } from "../agent-relay-connector.mjs";

const root = new URL("../", import.meta.url);
const read = async (path) => (await readFile(new URL(path, root), "utf8")).replace(/\r\n/g, "\n");

test("a new chat adopts the session id from the start event instead of opening another chat", async () => {
  const app = await read("public/app.js");
  assert.match(app, /const sendViewEpoch = viewEpoch;/);
  const adoption = app.slice(app.indexOf("if (!previousStreamSessionId && !state.current && viewEpoch === sendViewEpoch) {"),app.indexOf("if (ownsView())",app.indexOf("if (!previousStreamSessionId && !state.current && viewEpoch === sendViewEpoch) {")));
  assert.ok(adoption.length);
  const adopt = new Function("previousStreamSessionId","state","viewEpoch","sendViewEpoch","streamSessionId","targetProjectId","draftKey","promptDrafts","attachmentDrafts","saveDraft",adoption);
  const state={current:null,currentProjectId:"P"}, drafts={"new:P":"pending"}, attachments=new Map([["new:P",[{name:"draft"}]]]);
  adopt(null,state,1,1,"S","P","new:P",drafts,attachments,()=>{});
  assert.deepEqual(state,{current:"S",currentProjectId:"P"});
  assert.equal(drafts["new:P"],undefined);assert.equal(attachments.has("new:P"),false);
  const switched={current:"other",currentProjectId:"Q"};
  adopt(null,switched,2,1,"S","P","new:P",{},new Map(),()=>{});
  assert.deepEqual(switched,{current:"other",currentProjectId:"Q"});
});

test("unsent prompt text is kept per conversation", async () => {
  const app = await read("public/app.js");
  assert.match(app, /localStorage\.getItem\("noctan\.drafts"\)/);
  assert.match(app, /async function loadSession\(id\) \{\s*if \(state\.running && state\.current === id\) return;\s*saveDraft\(\);/);
  assert.match(app, /function newSession\(projectId = null\) \{\s*saveDraft\(\);/);
  assert.match(app, /restoreDraft\(id\);/);
  assert.match(app, /restoreDraft\(draftKeyForProject\(state.currentProjectId\)\);/);
});

test("AskUserQuestion becomes a clickable question that answers the agent", async () => {
  const [server, app, desktop, preload] = await Promise.all([read("server.mjs"), read("public/app.js"), read("desktop.mjs"), read("preload.cjs")]);
  assert.match(server, /toolName === "AskUserQuestion"/);
  assert.match(server, /send\(res, "question", \{ id: qid, questions:/);
  assert.match(server, /updatedInput: \{ \.\.\.input, answers \}/);
  assert.match(server, /await decideApproval\(\{ approvals, active, input: await readBody\(req\)/);
  const approvals = new Map(), active = new Map([["s1", {}]]);
  const answers = {"Qual opção?":"Opção 2","Observação":"Texto livre"};
  let received;
  approvals.set("question", {sessionId:"s1", decide(allowed, values) { received={allowed, values}; approvals.delete("question"); }});
  approvals.set("relay", {sessionId:"s1", individual:true, decide() { assert.fail("question must not approve Relay"); }});
  const out = await decideApproval({approvals, active, input:{id:"question", allow:true, answers}, persistBypass:async () => assert.fail("question enables bypass")});
  assert.equal(out.status,200);
  assert.deepEqual(received,{allowed:true,values:answers});
  assert.equal(approvals.has("question"),false);
  assert.equal(approvals.has("relay"),true);
  assert.match(app, /type === "question"/);
  assert.match(app, /function askQuestion\(q\)/);
  assert.match(app, /noctanDesktop\?\.notify\?\.\("Noctan está fazendo uma pergunta"/);
  assert.match(preload, /notify: \(title, body\) => ipcRenderer\.send\("desktop:notify"/);
  assert.match(desktop, /ipcMain\.on\("desktop:notify"/);
});

test("code blocks get a copy button that writes to the clipboard", async () => {
  const [app, css, desktop] = await Promise.all([read("public/app.js"), read("public/style.css"), read("desktop.mjs")]);
  assert.match(app, /class="codeCopy" title="Copiar" aria-label="Copiar"><svg[\s\S]*?<\/svg><\/button><pre><code>/);
  assert.match(css, /\.codeCopy\.copied::before \{\s*content: "Copiado";/);
  assert.match(app, /navigator\.clipboard\.writeText\(button\.nextElementSibling\.textContent\)/);
  assert.doesNotMatch(app, /html \+= `<pre><code>/);
  assert.match(css, /\.codeCopy \{/);
  assert.match(desktop, /permission === "clipboard-sanitized-write"/);
});

test("background shell tasks do not become agents and finished agents stop the purple badge", async () => {
  const [server, app, css, html] = await Promise.all([read("server.mjs"), read("public/app.js"), read("public/style.css"), read("public/index.html")]);
  assert.match(server, /else if \(!isAgentTask\(s, m\)\) \{/);
  assert.match(server, /Object\.values\(s\.agents \|\| \{\}\)\.filter\(isRealAgent\)/);
  assert.match(server, /m\.subtype === "task_notification" && s\.agents\?\.\[m\.task_id\]/);
  assert.match(app, /classList\.toggle\("running", state\.agents\.some/);
  assert.match(css, /\.agentsButton\.running\{/);
  assert.doesNotMatch(html, /assistente local/);
});

test("Android APK checks the latest GitHub release and opens the system installer", async () => {
  const [activity, manifest] = await Promise.all([
    read("mobile/android/app/src/main/java/app/noctan/mobile/MainActivity.java"),
    read("mobile/android/app/src/main/AndroidManifest.xml"),
  ]);
  assert.match(activity, /api\.github\.com\/repos\/yanoliveira16\/Noctan\/releases\/latest/);
  assert.match(activity, /isNewerVersion\(version, BuildConfig\.VERSION_NAME\)/);
  assert.match(activity, /PackageInstaller\.STATUS_PENDING_USER_ACTION/);
  assert.doesNotMatch(activity, /\.transferTo\(|\.readAllBytes\(/);
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /android:launchMode="singleTop"/);
});

test("Android keeps the working pairing and shows its version", async () => {
  const [mobile, activity] = await Promise.all([
    read("mobile/android/app/src/main/assets/index.html"),
    read("mobile/android/app/src/main/java/app/noctan/mobile/MainActivity.java"),
  ]);
  assert.match(mobile, /await refreshStatus\(\);assertConnection\(epoch\);rememberConnection\(\);await projects\.refreshList\(\);assertConnection\(epoch\);await loadSessions\(false\)/);
  assert.match(mobile, /await refreshStatus\(\);assertConnection\(epoch\);rememberConnection\(\);await projects\.refreshList\(\);assertConnection\(epoch\);await loadSessions\(true\)/);
  assert.match(mobile, /\$\("appVersion"\)\.textContent="v"\+window\.NoctanNative\.getVersion\(\)/);
  assert.match(activity, /public String getVersion\(\) \{ return BuildConfig\.VERSION_NAME; \}/);
});

test("phone loads PC image attachments with the pairing token and stops re-rendering every second", async () => {
  const [mobile, gateway] = await Promise.all([read("mobile/android/app/src/main/assets/index.html"), read("mobile-gateway.mjs")]);
  assert.match(gateway, /\/\^\\\/api\\\/attachments\\\/\[\^\/\]\+\$\/\.test\(path\)/);
  assert.match(mobile, /function setImageSource\(img,src\)/);
  assert.match(mobile, /fetch\(src,\{headers:authHeaders\(\)\}\)/);
  assert.match(mobile, /if\(sig!==state\.renderSig\|\|\$\("chat"\)\.childElementCount===0\)\{state\.renderSig=sig;renderSession\(s\);\}/);
});

test("phone hides empty terminal-task agents and only paints Agents purple while one runs", async () => {
  const mobile = await read("mobile/android/app/src/main/assets/index.html");
  assert.match(mobile, /state\.agents=\(Array\.isArray\(agents\)\?agents:\[\]\)\.filter\(isRealAgent\)/);
  assert.match(mobile, /classList\.toggle\("running",state\.agents\.some/);
  assert.match(mobile, /\.agentsBtn\.running\{/);
});

