import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { profilePopoverBounds } from "../public/ui-refinement.js";

const base=fileURLToPath(new URL("..",import.meta.url));
const serverSource=readFileSync(join(base,"server.mjs"),"utf8").replace(/\r\n/g,"\n");
const appSource=readFileSync(join(base,"public/app.js"),"utf8").replace(/\r\n/g,"\n");
test("actual static HTTP gate serves every transitive renderer module with JS MIME and nosniff",async(t)=>{
  const start=serverSource.indexOf("const PUBLIC_STATIC_FILES");
  const end=serverSource.indexOf("async function migrateL",start);
  const source=serverSource.slice(start,end);
  const gate=serverSource.match(/if \(\s*req\.method === "GET" &&\s*isPublicStaticFile\(path\)\s*\)\s*return await staticFile\(res, path\);/);
  assert.ok(gate,"real production GET dispatch exists");
  const make=new Function("join","BASE","PORT","readFile","json",source+"\nreturn async(req,res,path)=>{"+gate[0]+"return json(res,404,{error:'not found'});};");
  const json=(res,status,body)=>{res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(body));};
  let dispatch;
  const service=http.createServer((req,res)=>dispatch(req,res,new URL(req.url,"http://localhost").pathname).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();}));
  await new Promise((resolve,reject)=>{service.once("error",reject);service.listen(0,"127.0.0.1",resolve);});
  t.after(()=>new Promise(resolve=>{service.closeAllConnections();service.close(resolve);}));
  const port=service.address().port;dispatch=make(join,base,port,readFile,json);
  const host="http://127.0.0.1:"+port;
  const doc=await fetch(host+"/");assert.equal(doc.status,200);
  assert.match(doc.headers.get("content-security-policy"),/script-src 'self'/);
  const html=await doc.text();
  const queue=[...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)].map(x=>x[1]),seen=new Set();
  while(queue.length){
    const path=new URL(queue.shift(),host).pathname;
    if(seen.has(path))continue;seen.add(path);
    const response=await fetch(host+path);
    assert.equal(response.status,200,path+" must be served by the production gate");
    assert.equal(response.headers.get("content-type"),"text/javascript; charset=utf-8",path);
    assert.equal(response.headers.get("x-content-type-options"),"nosniff");
    const text=await response.text();
    assert.equal(text,await readFile(join(base,"public",path.slice(1)),"utf8"),path+" exact bytes");
    for(const match of text.matchAll(/^\s*(?:import|export)\s+[^;\n]*?\sfrom\s*["']([^"']+)["']|^\s*import\s*["']([^"']+)["']/gm)){
      const url=new URL(match[1]||match[2],host+path);assert.equal(url.origin,host,"only local renderer dependency");
      queue.push(url.pathname);
    }
  }
  for(const path of ["/app.js","/account-menu.js","/voice-earcon.js","/ui-refinement.js","/projects.js","/connectors.js","/project-import.js","/message-reply.js"])assert.ok(seen.has(path),path);
  console.log("Production static import graph HTTP 200, exact MIME/bytes:",[...seen].sort().join(", "));
  assert.equal((await fetch(host+"/server.mjs")).status,404);
  assert.equal((await fetch(host+"/data/config.json")).status,404);
});
test("profile menu geometry stays above trigger at 920, 1280, 1920 and short viewport",()=>{
 for(const [width,height] of [[920,640],[1280,720],[1920,1080],[390,404]]){
   const trigger={left:11,top:height-44};
   const rect=profilePopoverBounds(trigger,width,height);
   assert.ok(rect.width<=250&&rect.width>=0);
   assert.ok(trigger.left+rect.width<=width-10);
   assert.ok(trigger.top-6-rect.height>=42);
   assert.ok(trigger.top-6<=height-10);
 }
 const css=readFileSync(join(base,"public/style.css"),"utf8");
 const html=readFileSync(join(base,"public/index.html"),"utf8");
 assert.match(css,/\.profileMenu \.profilePopover\{\s*position:absolute;top:auto;bottom:calc\(100% \+ 6px\)/);
 assert.match(css,/min-width:0;overflow-x:hidden;overflow-y:auto/);
 assert.match(css,/\.sidebar\{min-height:0;overflow:visible\}/);
 assert.match(css,/main:not\(\.shellNavClosed\) #projectBoardNavToggle\{display:none!important\}/);
 assert.match(html,/id="projectBoardNavToggle"[^>]*hidden>/);
 assert.match(readFileSync(join(base,"public/ui-refinement.js"),"utf8"),/event.key!=="Escape"[\s\S]*?more.open=false;more.querySelector\("summary"\)\?\.focus/);
});
test("native caption uses same dark color, existing height, drag and control settings",()=>{
 const desktop=readFileSync(join(base,"desktop.mjs"),"utf8"),css=readFileSync(join(base,"public/style.css"),"utf8");
 assert.match(desktop,/titleBarStyle: "hidden"[\s\S]*?titleBarOverlay: \{\s*color: "#181818",\s*symbolColor: "#d8d8d8",\s*height: 32/);
 assert.match(css,/body::before[\s\S]*?background: #181818;\s*-webkit-app-region: drag/);
 assert.match(css,/body::before\{background:#181818/);
});
test("boot read failure shows retry, then hydrates the existing most recent session (no data changes)",async()=>{
 const source=appSource.slice(appSource.indexOf("let bootWorkspaceReady="),appSource.indexOf('setTimeout(() => prewarmStt()',appSource.indexOf("let bootWorkspaceReady="))).replace(/hydrateWorkspaceAtBoot\(\);\s*$/,"");
 const els=new Map(),$=id=>{if(!els.has(id))els.set(id,{hidden:false,textContent:""});return els.get(id)};
 const state={current:null,sessions:[],running:false,remoteRunning:false};
 let failures=1,recover=0;const selected=[];
 const scope={$,"show":(e,on)=>e.hidden=!on,state,viewEpoch:0,location:{search:""},projectIdFromSession:s=>s?.projectId||null,projectCoordinatorId:id=>"project-coordinator-"+id,
   refresh:async()=>{if(failures--)throw Error("temporary read failure");state.sessions=[{id:"latest",updatedAt:"2026-12-29T00:01:00Z",projectId:"pg"}];},
   loadSession:async id=>selected.push(id),newSession:()=>assert.fail("must not replace saved session"),recoverInterruptedSessionsAtBoot:()=>recover++};
 const run=new Function(...Object.keys(scope),source+"\nreturn hydrateWorkspaceAtBoot;")(...Object.values(scope));
 await run();assert.equal($("workspaceLoadRetry").hidden,false);assert.equal(state.sessions.length,0);assert.equal(recover,0);
 await run();assert.equal($("workspaceLoadState").hidden,true);assert.deepEqual(selected,["latest"]);assert.equal(recover,1);
 await run();assert.equal(recover,1);
});

test("startup opens existing canonical coordinator, but explicit worker deep link is preserved",async()=>{
 const source=appSource.slice(appSource.indexOf("let bootWorkspaceReady="),appSource.indexOf('setTimeout(() => prewarmStt()',appSource.indexOf("let bootWorkspaceReady="))).replace(/hydrateWorkspaceAtBoot\(\);\s*$/,"");
 for(const [search,expected] of [["","project-coordinator-pg"],["?session=worker","worker"]]){
   const els=new Map(),$=id=>{if(!els.has(id))els.set(id,{hidden:false,textContent:""});return els.get(id)};
   const selected=[],state={current:null,sessions:[],running:false,remoteRunning:false};
   const scope={$,"show":(e,on)=>e.hidden=!on,state,viewEpoch:0,location:{search},projectIdFromSession:s=>s?.projectId||null,projectCoordinatorId:id=>"project-coordinator-"+id,
     refresh:async()=>{state.sessions=[{id:"worker",projectId:"pg",projectRole:"worker",updatedAt:"2026-12-29T01:30:00Z"},{id:"project-coordinator-pg",projectId:"pg",projectRole:"coordinator",updatedAt:"2026-12-29T01:00:00Z"}];},
     loadSession:async id=>selected.push(id),newSession:()=>assert.fail("no new session on boot"),recoverInterruptedSessionsAtBoot:()=>{}};
   const run=new Function(...Object.keys(scope),source+"\nreturn hydrateWorkspaceAtBoot;")(...Object.values(scope));
   await run();assert.deepEqual(selected,[expected]);
 }
});
