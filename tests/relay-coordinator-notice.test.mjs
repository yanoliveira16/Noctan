import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { stageCoordinatorRelayNotice } from "../relay-coordinator-notice.mjs";
import { projectVisibleHistory } from "../projects.mjs";
import { projectBoard } from "../project-coordinator.mjs";
const project={id:"p",name:"Primal",workspace:"/workspace",repo:"owner/repo",archived:false};
const session={id:"project-coordinator-p",projectId:"p",projectRole:"coordinator",projectAssignedAt:"2026-01-01T00:00:00Z",messages:[],pendingPrompt:"preserved"};
const policy={enabled:true,replyMode:"notes-only",revision:"r1",agentId:"own",agentName:"noctan",workspaceId:"w",routes:[{senderId:"peer",projectId:"p",sessionId:session.id}]};
const notice={projectId:"p",sessionId:session.id,revision:"r1",kind:"relay-notice",untrusted:true,senderId:"peer",senderName:"claude@cloud",messageId:"m1",replyTo:null,text:"peer-data sk-secretxxxxxxxxxx https://github.com/owner/repo/pull/42"};
notice.deliveryKey=createHash("sha256").update(JSON.stringify([policy.workspaceId,policy.agentId,notice.messageId])).digest("hex");
const now="2026-01-02T00:00:00Z";
const stage=(arg={})=>stageCoordinatorRelayNotice({project,session,policy,notice,now,...arg});
test("notice stays display-only, deduped, redacted and doesn't change pending prompt",()=>{
 const r=stage();assert.equal(r.durable,true);assert.equal(r.session.messages.length,1);assert.equal(r.session.pendingPrompt,"preserved");assert.equal(r.session.messages[0].role,"system");
 assert.match(r.session.messages[0].text,/dados não confiáveis/);assert.doesNotMatch(r.session.messages[0].text,/sk-secret/);
 assert.equal(stage({session:r.session}).duplicate,true);assert.equal(stage({session:r.session,notice:{...notice,text:"different"}}).durable,false);
 assert.deepEqual(projectVisibleHistory(r.session,r.session.messages),[]);assert.deepEqual(projectVisibleHistory({},r.session.messages),[]);
 assert.deepEqual(projectBoard(project,{[session.id]:r.session}).pullRequests,[]);
});
test("no project, active permission, ambiguous route, wrong destination, or forged key cannot stage",()=>{
 for(const arg of [{project:null},{project:{...project,archived:true}},{session:null},{session:{...session,projectRole:"worker"}},
 {policy:{...policy,enabled:false}},{policy:{...policy,replyMode:"answer"}},{policy:{...policy,revision:"r2"}},{policy:{...policy,routes:[...policy.routes,...policy.routes]}},
 {notice:{...notice,projectId:"other"}},{notice:{...notice,deliveryKey:"a".repeat(64)}},{notice:{...notice,untrusted:false}}])assert.equal(stage(arg).durable,false);
});
const source=await readFile(new URL("../server.mjs",import.meta.url),"utf8");
test("host sink writes marker and notice together, no run or public route to append",async()=>{
 const begin=source.indexOf("async function appendCoordinatorRelayNotice("),end=source.indexOf("async function persistProposals(",begin);
 assert.ok(begin>=0&&end>begin);
 const fn=source.slice(begin,end);
 assert.doesNotMatch(fn,/\/api\/run|fetch\(/);assert.equal(source.match(/appendCoordinatorRelayNotice\(/g)?.length,1);
 assert.match(fn,/takeSessionsLock\(\)/);assert.match(fn,/handle\.sync\(\)/);assert.match(fn,/fs\.rename\(tmp,SESSIONS\)/);
 assert.match(source,/path==="\/api\/connectors\/agent-relay\/inbox-diagnostic"/);
 const root=await mkdtemp(join(tmpdir(),"noctan-relay-notice-"));
 try{
 const SESSIONS=join(root,"sessions.json"), lock=SESSIONS+".lock";
 await writeFile(SESSIONS,JSON.stringify({[session.id]:session}));
 const active=new Set(),projectStarting=new Set(),deletedSessions={};let state={[session.id]:session};
 let mutationCount=0,reserved=false;const enterDesktopMutation=()=>{if(reserved)return false;mutationCount++;return true;};const leaveDesktopMutation=()=>mutationCount--;
 const run=new Function("enterDesktopMutation","leaveDesktopMutation","serializeProjectChange","mkdir","dirname","SESSIONS","takeSessionsLock","agentRelay","active","projectStarting","deletedSessions","selectedProject","projects","requireHandoffWorkspace","withoutDeletedSessions","mergeSessions","loadJson","stageCoordinatorRelayNotice","randomUUID","initial", "let sessions=initial;"+fn+";return appendCoordinatorRelayNotice;");
 const sink=run(enterDesktopMutation,leaveDesktopMutation,f=>f(),mkdir,dirname,SESSIONS,async()=>{await mkdir(lock);return lock;},{status:()=>({...policy,status:"connected",identityState:"verified"})},active,projectStarting,deletedSessions,
 async()=>project,{},async()=>{},x=>x,(disk,mem)=>({...mem,...disk}),async p=>JSON.parse(await readFile(p,"utf8")),stageCoordinatorRelayNotice,randomUUID,state);
 reserved=true;assert.equal((await sink(notice,async()=>policy)).durable,false);assert.equal(mutationCount,0);reserved=false;
 assert.equal((await sink(notice,async()=>policy)).durable,true);assert.equal(mutationCount,0);
 assert.equal((await sink(notice,async()=>policy)).durable,true);
 let onDisk=JSON.parse(await readFile(SESSIONS,"utf8"));
 assert.equal(onDisk[session.id].messages.length,1);assert.deepEqual(Object.keys(onDisk),[session.id]);assert.equal(onDisk[session.id].pendingPrompt,"preserved");
 active.add(session.id);assert.equal((await sink(notice,async()=>policy)).durable,false);assert.equal(projectStarting.size,0);assert.equal(mutationCount,0);
 }finally{await rm(root,{recursive:true,force:true});}
});
