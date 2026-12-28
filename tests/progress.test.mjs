import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src=readFileSync(new URL("../public/app.js",import.meta.url),"utf8").replace(/\r\n/g,"\n");
const css=readFileSync(new URL("../public/style.css",import.meta.url),"utf8");
test("run progress is in the chat, expandable and tied to actual events",()=>{
  assert.match(src,/document\.createElement\("details"\)/);
  assert.match(src,/\$\("chat"\)\.append\(details\)/);
  assert.match(src,/updateProgress\("Agente inicializado"\)/);
  assert.match(src,/updateProgress\("Usando ferramenta:/);
  assert.match(src,/updateProgress\("Aguardando autoriza/);
  assert.match(src,/thinkingMessages/);
  assert.match(css,/\.agentProgressLog/);
});
test("Medium label is valid unicode",()=>{
 assert.match(src,/M\\u00e9dio|Médio/);
});
test("completed stream reloads the persisted conversation before returning idle",async()=>{
  const section=src.slice(src.indexOf("    endProgress();\n    setRunning(false);\n    if (streamSessionId) await loadSession"),src.indexOf('    show($("pending"), false);',src.indexOf("    endProgress();\n    setRunning(false);\n    if (streamSessionId) await loadSession")));
  assert.ok(section);
  const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
  const run=new AsyncFunction("streamSessionId","endProgress","setRunning","loadSession","refresh",section);
  const calls=[];
  await run("A",()=>calls.push("end"),v=>calls.push(v),async id=>calls.push(id),async()=>calls.push("refresh"));
  assert.deepEqual(calls,["end",false,"A"]);
  calls.length=0;
  await run("A",()=>{},()=>{},async()=>{throw Error("load failed");},async()=>calls.push("refresh"));
  assert.deepEqual(calls,["refresh"]);
  calls.length=0;
  await run(null,()=>{},()=>{},async id=>calls.push(id),async()=>calls.push("refresh"));
  assert.deepEqual(calls,[]);
});
