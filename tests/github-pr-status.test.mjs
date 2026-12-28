import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { linkedGithubRepo,ghReadOnlyEnv,readGhPr,createGithubPrStatus } from "../github-pr-status.mjs";
import { projectBoard } from "../project-coordinator.mjs";
const project={id:"project-1",repo:"https://github.com/Owner/Repo"};
const pr=(number,sessionId="s")=>({number:String(number),url:"https://github.com/Owner/Repo/pull/"+number,sessionId});
const board=(links=[pr(1)])=>({threads:[{id:"s",updatedAt:"2026-12-01T00:00:00.000Z"}],pullRequests:links});
const result=(number,state="OPEN",extras={})=>({number,state,isDraft:false,mergedAt:state==="MERGED"?"2026-12-28T00:00:00Z":null,
  url:"https://github.com/owner/repo/pull/"+number,...extras});
const stateOf=x=>x.pullRequests[0].state;
test("strict linked GitHub repository only; malformed, other host, credentials and injection rejected",()=>{
 for(const val of ["owner/repo","https://github.com/Owner/Repo","https://github.com/Owner/Repo.git/"])assert.equal(linkedGithubRepo(val),"owner/repo");
 for(const val of ["","https://gitlab.com/owner/repo","https://github.com.evil/owner/repo","https://github.com@evil/owner/repo",
  "https://user:token@github.com/owner/repo","https://github.com/owner/repo?x=1","https://github.com/owner/repo#x",
  "https://github.com/owner/repo/pull/1","owner/..","-owner/repo","owner/repo;whoami","owner/repo\n","owner/repo%20","owner/-- repo"])assert.equal(linkedGithubRepo(val),null);
});
test("execFile fixed args, no shell, finite timeout and buffer, only allowlisted env; no token inspection",async()=>{
 const env={PATH:"fake",HOME:"/home/user",APPDATA:"app",ANTHROPIC_API_KEY:"test",GH_TOKEN:"test",OPENAI_API_KEY:"test",GH_HOST:"attacker"};
 Object.defineProperty(env,"SECRET_KEY",{enumerable:true,get(){throw Error("must not inspect");}});
 const out=ghReadOnlyEnv(env);
 assert.equal(out.PATH,"fake");assert.equal(out.GH_HOST,"github.com");assert.equal(out.GH_PROMPT_DISABLED,"1");
 for(const k of ["GH_TOKEN","ANTHROPIC_API_KEY","OPENAI_API_KEY","SECRET_KEY"])assert.equal(Object.hasOwn(out,k),false);
 let calls=0;
 const exec=(file,args,options,cb)=>{calls++;assert.equal(file,"gh");assert.deepEqual(args,["pr","view","123","--repo","github.com/owner/repo","--json","number,state,mergedAt,isDraft,url"]);
  assert.equal(options.shell,false);assert.equal(options.windowsHide,true);assert.equal(options.cwd,"/home/user");
  assert.equal(options.timeout,4000);assert.equal(options.maxBuffer,16384);assert.equal(options.env.GH_PROMPT_DISABLED,"1");cb(null,JSON.stringify(result(123)));};
 assert.match(await readGhPr("owner/repo",123,{exec,env,cwd:"/home/user"}),/"state":"OPEN"/);
 await assert.rejects(()=>readGhPr("owner/repo;bad",123,{exec}));await assert.rejects(()=>readGhPr("owner/repo",-1,{exec}));assert.equal(calls,1);
 const badExec=(_,__,___,cb)=>cb(Error("private-token"),"private-json","private-error");
 await assert.rejects(()=>readGhPr("owner/repo",1,{exec:badExec}),{message:"unavailable"});
});
test("first board nonblocking unknown, validated OPEN/MERGED/CLOSED from exact response; cache scoped and expires",async()=>{
 let clock=1000,calls=0;
 const service=createGithubPrStatus({read:async(repo,n)=>{assert.equal(repo,"owner/repo");calls++;return result(n,n===1?"OPEN":n===2?"MERGED":"CLOSED",{isDraft:n===1,title:"private",secret:"secret"});},now:()=>clock,ttlMs:100});
 const b=board([pr(1),pr(2),pr(3)]);
 const first=service.view(project,b);assert(first.pullRequests.every(p=>p.state==="UNKNOWN"));
 await service.settled();assert.equal(calls,3);
 const view=service.view(project,b);assert.deepEqual(view.pullRequests.map(p=>p.state),["OPEN","MERGED","CLOSED"]);
 assert.equal(view.pullRequests[0].isDraft,true);assert.equal(view.pullRequests[1].mergedAt,"2026-12-28T00:00:00Z");
 assert.equal(view.pullRequests[2].mergedAt,null);assert.equal(view.pullRequests[0].checkedAt,new Date(clock).toISOString());
 assert.doesNotMatch(JSON.stringify(view),/private|secret/);assert.equal(calls,3);
 assert.equal(stateOf(service.view({...project,id:"other-project"},b)),"UNKNOWN");await service.settled();assert.equal(calls,6);
 clock=1101;assert.equal(stateOf(service.view(project,b)),"UNKNOWN");await service.settled();assert.equal(calls,9);
});
test("different project/cross repo, missing thread, unlinked/archived and malformed links never invoke gh",async()=>{
 let calls=0;const service=createGithubPrStatus({read:async()=>{calls++;return result(1);}});
 for(const p of [{...project,repo:""},{...project,repo:"https://other.example/owner/repo"},{...project,archived:true}])
  assert.equal(stateOf(service.view(p,board())),"UNKNOWN");
 const b=board([{...pr(1),url:"https://github.com/other/repo/pull/1"},pr(2,"alien"),
  {...pr(1),number:"2"},{...pr(1),url:"https://github.com/owner/repo/pull/1?x=y"},{...pr(1),url:"https://evil.example/Owner/Repo/pull/1"},pr(0)]);
 assert(service.view(project,b).pullRequests.every(x=>x.state==="UNKNOWN"));await service.settled();assert.equal(calls,0);
 // Existing projectBoard filters the source by actual project membership/time, not title or content.
 const at="2026-12-01T00:00:00.000Z";
 const sessions={other:{id:"other",projectId:"other-project",projectAssignedAt:at,messages:[{role:"assistant",at,text:"https://github.com/Owner/Repo/pull/88"}]},
  s:{id:"s",projectId:project.id,projectAssignedAt:at,messages:[{role:"assistant",at,text:"https://github.com/Owner/Repo/pull/1"},{role:"system",kind:"relay-notice",at,text:"https://github.com/Owner/Repo/pull/99"}]}};
 assert.equal(projectBoard(project,sessions).pullRequests.length,1);
});
test("invalid result, wrong repo/number, missing merge timestamp and error yield neutral state and failure cache",async()=>{
 let clock=1000,calls=0;
 const values=[result(2),result(1,"MERGED",{mergedAt:null}),result(1,"UNKNOWN"),result(1,"OPEN",{url:"https://github.com/alien/repo/pull/1"}),Error("sk-private")];
 const service=createGithubPrStatus({read:async()=>{const v=values[calls++];if(v instanceof Error)throw v;return v;},now:()=>clock,errorTtlMs:100});
 for(let i=0;i<values.length;i++){service.view(project,board());await service.settled();
  const out=service.view(project,board());assert.equal(stateOf(out),"UNKNOWN");assert.equal(out.pullRequests[0].isDraft,null);
  assert.doesNotMatch(JSON.stringify(out),/private/);assert.equal(calls,i+1);clock+=101;}
});
test("global concurrency two, dedup while pending, per-board bounded queue",async()=>{
 let active=0,peak=0,calls=0;const release=[];
 const service=createGithubPrStatus({read:(repo,n)=>new Promise(resolve=>{calls++;active++;peak=Math.max(peak,active);release.push(()=>{active--;resolve(result(n));});}),
  maxPerBoard:3,maxQueue:4});
 const b=board(Array.from({length:20},(_,i)=>pr(i+1)));service.view(project,b);await new Promise(r=>setImmediate(r));
 assert.equal(calls,2);service.view(project,b);await new Promise(r=>setImmediate(r));assert.equal(calls,2);
 // One more eligible job can be queued (maxQueue includes active).
 while(release.length){release.shift()();await new Promise(r=>setImmediate(r));}
 await service.settled();assert.equal(calls,4);assert.equal(peak,2);
});
test("hung read times out, no raw error, cache stops repeated calls",async()=>{
 let calls=0;const service=createGithubPrStatus({read:()=>{calls++;return new Promise(()=>{});},timeoutMs:10});
 service.view(project,board());await service.settled();const out=service.view(project,board());
 assert.equal(stateOf(out),"UNKNOWN");assert.equal(typeof out.pullRequests[0].checkedAt,"string");assert.equal(calls,1);
});
test("board handler enriches only projectBoard projection and package includes runtime",async()=>{
 const s=await readFile(new URL("../server.mjs",import.meta.url),"utf8");
 assert.match(s,/const board=projectBoard\(project,sessions,projectBoardOptions\(\)\);\s*return json\(res,200,\{\.\.\.githubPrStatus\.view\(project,board\),model:projectModel\(\)\}\);/);
 const p=JSON.parse(await readFile(new URL("../package.json",import.meta.url),"utf8"));assert(p.build.files.includes("github-pr-status.mjs"));
});
