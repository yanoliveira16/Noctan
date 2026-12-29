import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,stat,lstat,realpath,rm,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import http from "node:http";
import {existsSync,createReadStream} from "node:fs";
import {projectFields, projectSystemInstructions} from "../projects.mjs";
import {importGeneratedVideos} from "../generated-images.mjs";
import {videoSourceAllowed,setVoicePrompt} from "../public/ui-refinement.js";
test("project customization persists only presentation fields, validates symbols and palette",async()=>{
 const first=await projectFields({name:"Primal Gods",icon:"⚡",color:"purple"});
 assert.equal(first.icon,"⚡");assert.equal(first.color,"purple");
 const second=await projectFields({name:"Terra"},first);
 assert.equal(second.name,"Terra");assert.equal(second.icon,"⚡");assert.equal(second.color,"purple");
 assert.equal((await projectFields({icon:"",color:""},second)).icon,"");
 for(const patch of [{icon:"<img>"},{icon:"a".repeat(17)},{color:"#bad"},{color:"url(evil)"},{icon:"\n\u202e"}])
  await assert.rejects(projectFields(patch,first),{status:400});
 assert.doesNotMatch(projectSystemInstructions(first),/⚡|purple/);
});
test("live voice keeps caret/selection unless at end, including unchanged text",()=>{
 const p={value:"abc",selectionStart:1,selectionEnd:2,selectionDirection:"forward",scrollTop:5,style:{},setSelectionRange(a,b,d){this.selectionStart=a;this.selectionEnd=b;this.selectionDirection=d;},scrollHeight:44};
 p.ownerDocument={activeElement:p};
 const old=globalThis.CSS;globalThis.CSS={supports:()=>true};
 try{setVoicePrompt(p,"abcdef");assert.equal(p.selectionStart,1);assert.equal(p.selectionEnd,2);assert.equal(p.scrollTop,5);p.selectionStart=p.selectionEnd=6;setVoicePrompt(p,"abcdefgh");assert.equal(p.selectionStart,8);assert.equal(p.selectionEnd,8);setVoicePrompt(p,"abcdefgh");assert.equal(p.selectionStart,8);}
 finally{globalThis.CSS=old;}
});
test("only authorized same-origin or attached video data can be rendered",()=>{
 for(const src of ["/api/attachments/clip.mp4","/api/attachments/test.webm","data:video/mp4;base64,AAAA"])assert.equal(videoSourceAllowed(src),true,src);
 for(const src of ["https://evil.invalid/test.mp4","file:///private/clip.mp4","javascript:foo.mp4","/private/clip.webm","/api/attachments/../x.mp4","data:text/html;base64,AAAA"])assert.equal(videoSourceAllowed(src),false,src);
});
test("only new valid local project videos attach; no external URLs, old videos or symlink escapes",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"noctan-video-")),workspace=join(dir,"project"),outside=join(dir,"other"),attachmentsDir=join(dir,"attachments");
 try {
  await mkdir(workspace);await mkdir(outside);
  const header=Buffer.from("0000ftypisom");
  await writeFile(join(workspace,"old.mp4"),header);
  const since=Date.now()+5;await new Promise(resolve=>setTimeout(resolve,20));
  await writeFile(join(workspace,"new.mp4"),header);
  await writeFile(join(workspace,"fake.mp4"),Buffer.alloc(12));
  await writeFile(join(outside,"outside.mp4"),header);
  // Windows normally requires elevated symlink privilege for file links.
  // A directory junction needs no elevation and exercises the same realpath
  // escape boundary. On Unix keep the original file-link test.
  let escapeCandidate="escape.mp4";
  if(process.platform==="win32"){
    await symlink(outside,join(workspace,"escape-dir"),"junction");
    escapeCandidate=join("escape-dir","outside.mp4");
  }else await symlink(join(outside,"outside.mp4"),join(workspace,"escape.mp4"));
  assert.equal(await realpath(join(workspace,escapeCandidate)),await realpath(join(outside,"outside.mp4")));
  const saved=await importGeneratedVideos({workspace,attachmentsDir,since,evidence:["new.mp4","old.mp4","fake.mp4",escapeCandidate,join(outside,"outside.mp4"),"https://example.invalid/new.mp4"]});
  assert.equal(saved.length,1);assert.match(saved[0],/^generated-new-.*\.mp4$/);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("real attachment HTTP handler serves bounded video ranges and rejects invalid or missing local files",async()=>{
 const root=await mkdtemp(join(tmpdir(),"noctan-http-video-")),ATTACHMENTS=join(root,"attachments");
 await mkdir(ATTACHMENTS);
 const data=Buffer.from("0000ftypisom0123456789");await writeFile(join(ATTACHMENTS,"clip.mp4"),data);
 const outsideDir=join(root,"outside");await mkdir(outsideDir);
 const outside=join(outsideDir,"outside.mp4");await writeFile(outside,data);
 // Windows junction at a video-shaped path is an actual reparse point,
 // so lstat must reject it just as it rejects a Unix file symlink.
 if(process.platform==="win32")await symlink(outsideDir,join(ATTACHMENTS,"escape.mp4"),"junction");
 else await symlink(outside,join(ATTACHMENTS,"escape.mp4"));
 assert.equal((await lstat(join(ATTACHMENTS,"escape.mp4"))).isSymbolicLink(),true);
 const source=await readFile(new URL("../server.mjs",import.meta.url),"utf8");
 const from=source.indexOf('    if (req.method === "GET" && path.startsWith("/api/attachments/")) {');
 const to=source.indexOf('    if (req.method === "GET" && path === "/api/openai/models")',from);
 assert.ok(from>=0&&to>from);
 const code=source.slice(from,to);
 const handler=new Function("ATTACHMENTS","join","existsSync","createReadStream","lstat","readFile","json","return async(req,res,path)=>{"+code+"res.writeHead(404);res.end();}")(ATTACHMENTS,join,existsSync,createReadStream,lstat,readFile,(res,status,body)=>{res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(body));});
 const server=http.createServer((req,res)=>handler(req,res,new URL(req.url,"http://localhost").pathname));
 try {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+server.address().port+"/api/attachments/";
  let response=await fetch(base+"clip.mp4");assert.equal(response.status,200);assert.equal(response.headers.get("content-type"),"video/mp4");assert.deepEqual(Buffer.from(await response.arrayBuffer()),data);
  response=await fetch(base+"clip.mp4",{headers:{Range:"bytes=4-7"}});assert.equal(response.status,206);assert.equal(response.headers.get("content-range"),"bytes 4-7/"+data.length);assert.equal(await response.text(),"ftyp");
  response=await fetch(base+"clip.mp4",{headers:{Range:"bytes=-4"}});assert.equal(response.status,206);assert.equal(await response.text(),"6789");
  response=await fetch(base+"clip.mp4",{headers:{Range:"bytes=999-1000"}});assert.equal(response.status,416);
  response=await fetch(base+"escape.mp4");assert.equal(response.status,404);
  response=await fetch(base+"missing.mp4");assert.equal(response.status,404);
 }finally{await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
});
