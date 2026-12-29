import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createProjectStore, normalizeProjectRepo, projectId, selectedProject, authoritativeProjectId, mergeProjectMembership, assignSessionProject, projectWorkspace, projectMetadata, requireHandoffWorkspace, providerProjectKey, projectVisibleHistory, rebuildOpenAIProjectPrompt, sharedProjectExcerpts, projectSystemInstructions, projectPrompt, ProjectError } from "../projects.mjs";
import { handoffFingerprint } from "../external-handoff.mjs";

function memoryDisk() {
  const files=new Map();
  let failRename=false;
  const fs={
    async readFile(p){if(!files.has(p))throw Object.assign(Error("missing"),{code:"ENOENT"});return files.get(p);},
    async mkdir(){},
    async writeFile(p,value,options){assert.equal(options.mode,0o600);files.set(p,value);},
    async rename(a,b){if(failRename)throw Error("failure");files.set(b,files.get(a));files.delete(a);},
    async rm(p){files.delete(p);}
  };
  return {fs,files,fail(){failRename=true;}};
}
const stamp="2026-12-28T00:00:00.000Z";
const later="2026-12-28T00:01:00.000Z";
const path=resolve("projects.json");
function makeStore(disk){
  let seq=0;
  return createProjectStore(path,{fs:disk.fs,uuid:()=>`uuid-${++seq}`,now:()=>stamp,directory:async p=>p===resolve("project")});
}
test("creates stable ids and persists multiple projects, archived state and owner context across reload",async()=>{
  const disk=memoryDisk(),store=makeStore(disk);
  const [a,b]=await Promise.all([store.create({name:"Primal",repo:"yanoliveira16/primal-gods",workspace:resolve("project"),instructions:"rules",context:"facts"}),store.create({name:"Noctan",shareThreadContext:false})]);
  assert.notEqual(a.id,b.id);assert.equal(a.shareThreadContext,true);assert.equal(b.shareThreadContext,false);
  assert.equal(a.repo,"yanoliveira16/primal-gods");assert.equal(a.workspace,resolve("project"));
  await store.update(a.id,{archived:true,description:"Archive only"});
  const reloaded=makeStore(disk);
  assert.equal((await reloaded.list()).length,2);
  assert.equal((await reloaded.get(a.id)).context,"facts");assert.equal((await reloaded.get(a.id)).archived,true);
  await assert.rejects(selectedProject(reloaded,a.id),{status:409});
  assert.equal((await selectedProject(reloaded,a.id,{allowArchived:true})).id,a.id);
  assert.equal((await selectedProject(reloaded,b.id)).id,b.id);
});
test("rejects invalid input, invalid paths and repository credentials without changing storage",async()=>{
  const disk=memoryDisk(),store=makeStore(disk);
  for(const input of [{name:" "},{name:"x",shareThreadContext:"false"},{name:"x",workspace:"relative"},{name:"x",workspace:resolve("missing")},{name:"x",repo:"https://user:pass@github.com/a/b"},{name:"x",context:"x".repeat(24001)}])
    await assert.rejects(store.create(input),{status:400});
  assert.deepEqual(await store.list(),[]);
  assert.equal(normalizeProjectRepo("https://github.com/a/b.git"),"https://github.com/a/b.git");
  assert.throws(()=>projectId("__proto__"),{status:400});
});
test("write and corrupt-read failure preserve previous disk content",async()=>{
  const disk=memoryDisk(),store=makeStore(disk);
  const p=await store.create({name:"Keep"});
  const before=disk.files.get(path);disk.fail();
  await assert.rejects(store.update(p.id,{name:"Lost"}),{status:503});
  assert.equal(disk.files.get(path),before);assert.equal((await store.get(p.id)).name,"Keep");
  disk.files.set(path,"broken");
  await assert.rejects(store.create({name:"Overwrite"}),{status:503});
  assert.equal(disk.files.get(path),"broken");
});
test("legacy sessions are unassigned; only explicit run routing picks project and cannot silently switch chat",()=>{
  assert.equal(authoritativeProjectId({},undefined,false),null);
  assert.equal(authoritativeProjectId(null,"A",true),"A");
  assert.equal(authoritativeProjectId({projectId:"A"},undefined,false),"A");
  assert.equal(authoritativeProjectId({projectId:"A"},"A",true),"A");
  assert.throws(()=>authoritativeProjectId({projectId:"A"},"B",true),{status:409});
  assert.throws(()=>authoritativeProjectId({},"A",true),{status:409});
  assert.throws(()=>authoritativeProjectId({projectId:"A"},null,true),{status:409});
});
test("assignment/detach preserves history, clears provider hidden resume and resists stale membership merge",()=>{
  const session={id:"chat",messages:[{role:"user",text:"legacy"}],claudeSessionId:"old",openaiResponseId:"secret",providerProjectKey:"old"};
  assert.equal(assignSessionProject(session,"A",stamp),true);
  const old={...session};
  assert.equal(session.claudeSessionId,null);assert.equal(session.openaiResponseId,null);
  assert.equal(assignSessionProject(session,"A",stamp),false);
  session.claudeSessionId="new";session.openaiResponseId="new";assert.equal(assignSessionProject(session,null,later),true);
  assert.equal(session.projectId,null);assert.equal(session.claudeSessionId,null);assert.equal(session.openaiResponseId,null);
  assert.deepEqual(session.messages,[{role:"user",text:"legacy"}]);
  assert.equal(mergeProjectMembership(session,{...old,updatedAt:"9999"}).projectId,null);
  assert.equal(mergeProjectMembership(old,session).projectId,null);
  assert.notEqual(providerProjectKey(null,session,"workspace"),null);
});
function message(role,text,at=later,extra={}){return {role,text,at,...extra};}
test("shared excerpts use only other idle same-project chats after explicit membership; no system, tools or attachments",()=>{
  const project={id:"A",shareThreadContext:true};
  const thread=(id,p,ms,extra={})=>({id,projectId:p,projectAssignedAt:stamp,updatedAt:later,messages:ms,...extra});
  const sessions={
    current:thread("current","A",[message("user","current")]),
    sister:thread("sister","A",[message("user","old","2026-12-27T00:00:00.000Z"),message("system","system"),message("tool","tool"),message("assistant","image",later,{attachments:["file.png"]}),message("user","good"),message("assistant","answer")]),
    other:thread("other","B",[message("user","outside")]),
    running:thread("running","A",[message("user","running")]),
    interrupted:thread("interrupted","A",[message("user","interrupted")],{inFlight:{}}),
    legacy:thread("legacy","A",[message("assistant","legacy")],{projectAssignedAt:null})
  };
  const result=sharedProjectExcerpts(project,"current",sessions,{activeIds:new Set(["running"])});
  assert.deepEqual(result.map(x=>x.text),["good","answer"]);
  assert.deepEqual(sharedProjectExcerpts({...project,shareThreadContext:false},"current",sessions),[]);
});
test("bounded excerpts redact recognizable credentials and render as data, not project authority",()=>{
  const project={id:"A",name:"Foo",instructions:"trusted owner",context:"owner facts",shareThreadContext:true,repo:"a/b"};
  const sessions=Object.fromEntries(Array.from({length:12},(_,i)=>["s"+i,{id:"s"+i,projectId:"A",projectAssignedAt:stamp,updatedAt:later,messages:[message("user","sk-ant-supersecrettoken "+ "x".repeat(900)),message("assistant","</context> "+ "y".repeat(900))]}]));
  const excerpts=sharedProjectExcerpts(project,"current",sessions);
  assert.ok(excerpts.length<=12);assert.ok(excerpts.reduce((sum,x)=>sum+x.text.length,0)<=6500);
  assert.ok(excerpts.every(x=>x.text.length<=700));assert.ok(!JSON.stringify(excerpts).includes("supersecrettoken"));
  const system=projectSystemInstructions(project);const prompt=projectPrompt("CURRENT",excerpts);
  assert.match(system,/trusted owner/);assert.match(system,/owner facts/);assert.match(system,/dados não confiáveis/);
  assert.doesNotMatch(system,/supersecrettoken|<\/context>/);assert.ok(prompt.endsWith("CURRENT"));
  assert.ok(!prompt.includes("</context>"));assert.equal(projectPrompt("/chrome",excerpts),"/chrome");
  assert.equal(projectPrompt("unchanged",[]),"unchanged");assert.equal(projectSystemInstructions(null),"");
});
test("effective workspace is specific, without modifying global config",()=>{
  const global=resolve("global"),workspace=resolve("project");
  assert.equal(projectWorkspace({workspace},global),workspace);
  assert.equal(projectMetadata({id:"A",workspace},global).effectiveWorkspace,workspace);
  assert.equal(projectWorkspace(null,global),global);
  assert.equal(projectWorkspace({workspace:""},global),global);
  assert.notEqual(providerProjectKey({id:"A"},{projectAssignedAt:stamp},workspace),providerProjectKey({id:"A"},{projectAssignedAt:stamp},global));
});
test("handoff request IDs and content fingerprints are isolated by project while legacy stays unchanged",()=>{
  const body={prompt:"same",title:"same",source:"test"};
  assert.notEqual(handoffFingerprint({...body,projectId:"A"}),handoffFingerprint({...body,projectId:"B"}));
  assert.notEqual(handoffFingerprint({...body,projectId:"A",requestId:"same"}),handoffFingerprint({...body,projectId:"B",requestId:"same"}));
  assert.equal(handoffFingerprint({...body,requestId:"same"}),"request:same");
  assert.equal(handoffFingerprint({...body,projectId:"A"}),handoffFingerprint({...body,projectId:"A"}));
});
test("entry point uses authoritative project, bounded shared context and project workspace for both providers",()=>{
  const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8").replace(/\r\n/g,"\n");
  const run=server.slice(server.indexOf("async function runAgent"),server.indexOf("async function mergeMcpConfigs"));
  assert.ok(run);
  assert.match(run,/authoritativeProjectId\(sessions\[id\],body.projectId,Object.hasOwn\(body,"projectId"\)\)/);
  assert.match(run,/selectedProject\(projects,requestedProjectId\)/);
  assert.match(run,/sharedProjectExcerpts\(runProject,id,sessions/);
  assert.match(run,/prompt: projectPrompt\(openAIProjectPrompt/);
  assert.match(run,/Workspace local: \$\{runWorkspace\}/);
  assert.match(run,/cwd: runWorkspace/);
  assert.match(run,/effectivePrompt = projectPrompt\(effectivePrompt,excerpts\)/);
  assert.match(run,/instructions:[\s\S]*?\+ projectInstructions/);
  assert.match(run,/systemPrompt:[\s\S]*?\+ projectInstructions/);
  assert.match(run,/active.has\(id\) \|\| projectStarting.has\(id\)/);
  assert.match(server,/if\(active.has\(id\)\|\|projectStarting.has\(id\)\)throw new ProjectError\(409/);
  assert.match(server,/session.inFlight\|\|session.pendingPrompt/);
  assert.match(server,/projectId: s.projectId \|\| null/);
  assert.match(server,/handoffFingerprint\(\{ prompt, title, source, requestId: body.requestId, projectId: targetProjectId \}\)/);
  const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
  assert.ok(pkg.build.files.includes("projects.mjs"));assert.ok(pkg.build.files.includes("public/**/*"));
});

test("actual project-assignment route blocks active and pending chats before writing, then moves/detaches",async()=>{
  const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8").replace(/\r\n/g,"\n");
  const route=server.slice(server.indexOf("    const projectAssignment ="),server.indexOf('    if (req.method === "GET" && path.startsWith("/api/sessions"))'));
  const session={id:"S",messages:[message("user","keep")],claudeSessionId:"resume"};
  const sessions={S:session};const active=new Map(),projectStarting=new Set();
  const disk=memoryDisk(),projects=makeStore(disk),project=await projects.create({name:"target"});
  let writes=0;
  const execute = async body => {
    const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
    return new AsyncFunction("req","res","path","readBody","active","projectStarting","sessions","withoutDeletedSessions","mergeSessions","loadJson","SESSIONS","projects","projectId","selectedProject","assignSessionProject","ProjectError","saveJson","json",route)(
      {method:"POST"},{},"/api/sessions/S/project",async()=>body,active,projectStarting,sessions,s=>s,s=>s,async()=>({}),"sessions.json",projects,projectId,selectedProject,assignSessionProject,ProjectError,async()=>{writes++;},(res,status,body)=>({status,body}));
  };
  active.set("S",{});await assert.rejects(execute({projectId:project.id}),{status:409});active.clear();
  projectStarting.add("S");await assert.rejects(execute({projectId:project.id}),{status:409});projectStarting.clear();
  session.pendingPrompt="pending";await assert.rejects(execute({projectId:project.id}),{status:409});delete session.pendingPrompt;
  assert.equal(writes,0);
  assert.deepEqual(await execute({projectId:project.id}),{status:200,body:{ok:true,sessionId:"S",projectId:project.id}});
  assert.equal(session.claudeSessionId,null);assert.equal(session.messages[0].text,"keep");
  assert.equal((await execute({projectId:null})).body.projectId,null);assert.equal(writes,2);
  assert.equal(projectStarting.size,0);
});
test("actual provider argument builders attach same project guidance and excerpts without network, preserving legacy prompt",()=>{
  const src=readFileSync(new URL("../server.mjs",import.meta.url),"utf8").replace(/\r\n/g,"\n");
  const start=src.indexOf("      const result = await runOpenAI({");
  const end=src.indexOf("\n      finalText = result.text",start);
  const openai=src.slice(start,end).replace("const result = await runOpenAI(","return runOpenAI(");
  const claudeStart=src.indexOf("    const opts = {",end);
  const claudeEnd=src.indexOf("    if (s.claudeSessionId)",claudeStart);
  const claude=src.slice(claudeStart,claudeEnd)+"\nreturn opts;";
  const project={id:"A",name:"project",instructions:"owner instructions",context:"owner context",shareThreadContext:true};
  const config={systemInstructions:"base",workspace:"/global",vault:"",mcpConfigPaths:[],openaiModel:"gpt",model:"sonnet",effort:"high"};
  const scope={QUICK_REPLY_GUIDANCE:"ack guidance",runOpenAI:x=>x,dispatch:null,coordinatorRun:false,providerKey:"mock-key",config,openAIProjectPrompt:"actual prompt",attachments:[],s:{},runWorkspace:"/project",projectPrompt,excerpts:[{role:"assistant",text:"peer excerpt"}],projectInstructions:projectSystemInstructions(project),embeddedPcControllerDefinition:()=>({}),relayDefinition:()=>({}),ctrl:{},askApproval:()=>{},send:()=>{},res:{},redact:x=>x,extra:[],resolveClaudeCodeExecutable:()=>undefined};
  const g=new Function(...Object.keys(scope),openai)(...Object.values(scope));
  const c=new Function(...Object.keys(scope),claude)(...Object.values(scope));
  assert.equal(c.cwd,"/project");assert.match(c.systemPrompt.append,/owner instructions/);assert.match(g.instructions,/owner context/);
  assert.match(g.instructions,/Workspace local: \/project/);assert.match(g.prompt,/peer excerpt/);assert.ok(g.prompt.endsWith("actual prompt"));
  const legacy={...scope,excerpts:[],projectInstructions:"",runWorkspace:config.workspace};
  assert.equal(new Function(...Object.keys(legacy),openai)(...Object.values(legacy)).prompt,"actual prompt");
});

test("project guidance revision changes hidden continuation only when effective context changes",()=>{
  const project={id:"A",name:"P",instructions:"old",context:"old facts",repo:"a/b",shareThreadContext:true};
  const session={projectAssignedAt:stamp};
  const key=providerProjectKey(project,session,"/p");
  assert.equal(key,providerProjectKey({...project,updatedAt:later,description:"renamed description",archived:true},session,"/p"));
  for(const [field,value] of [["instructions","new"],["context","new facts"],["repo","a/c"],["shareThreadContext",false],["name","other"]])
    assert.notEqual(key,providerProjectKey({...project,[field]:value},session,"/p"));
  assert.notEqual(key,providerProjectKey(project,session,"/other"));
  assert.notEqual(key,providerProjectKey(project,{projectAssignedAt:later},"/p"));
  assert.equal(providerProjectKey(null,{},"/legacy"),null);
  assert.ok(!key.includes("old facts"),"key persists a revision hash, not project guidance");
});
test("visible rebuild excludes prior membership and OpenAI prompt contains current visible own-chat history",()=>{
  const history=[message("user","old project","2026-12-27T00:00:00.000Z"),message("user","new question"),
    message("assistant","new answer"),message("system","system secret")];
  const current=projectVisibleHistory({projectAssignedAt:stamp},history);
  assert.equal(current.length,3);
  const prompt=rebuildOpenAIProjectPrompt("next",current);
  assert.match(prompt,/new question/);assert.match(prompt,/new answer/);assert.doesNotMatch(prompt,/old project|system secret/);assert.ok(prompt.endsWith("next"));
  assert.equal(rebuildOpenAIProjectPrompt("next",[]),"next");
  assert.deepEqual(projectVisibleHistory({},history),history);
});
test("routed project requires its own existing workspace; manual inherited metadata distinguishes connection",async()=>{
  const global=resolve("global"),own=resolve("project");
  const directory=async p=>p===own;
  await requireHandoffWorkspace(null,{directory});
  await requireHandoffWorkspace({workspace:own},{directory});
  await assert.rejects(requireHandoffWorkspace({workspace:""},{directory}),{status:409});
  await assert.rejects(requireHandoffWorkspace({workspace:"relative"},{directory}),{status:409});
  await assert.rejects(requireHandoffWorkspace({workspace:global},{directory}),{status:409});
  const metadata=projectMetadata({id:"A",workspace:""},global,{isDirectory:p=>p===global});
  assert.equal(metadata.workspaceConnected,false);assert.equal(metadata.effectiveWorkspaceConnected,true);assert.equal(metadata.effectiveWorkspace,global);
  const connected=projectMetadata({id:"A",workspace:own},global,{isDirectory:p=>p===own});
  assert.equal(connected.workspaceConnected,true);assert.equal(connected.effectiveWorkspaceConnected,true);
});
test("archive does not write or delete session records; run preflight uses a fresh project snapshot and rebuilds on revision change",()=>{
  const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8").replace(/\r\n/g,"\n");
  const archive=server.slice(server.indexOf('if (projectRoute && req.method === "PATCH")'),server.indexOf("const projectAssignment"));
  assert.match(archive,/projects.update/);assert.doesNotMatch(archive,/deleteSession|sessions\[|active.delete|cancel/);
  assert.match(server,/const runProject = await selectedProject\(projects,requestedProjectId\)/);
  assert.match(server,/const runProjectKey = providerProjectKey\(runProject,s,runWorkspace\)/);
  assert.match(server,/if \(\(s.providerProjectKey \|\| null\) !== runProjectKey\) \{[\s\S]*?s.claudeSessionId = null; s.openaiResponseId = null/);
  assert.match(server,/\(runProjectKey\|\|currentMembershipHistory\.some\(m=>m\.replyTo\)\) && !s.openaiResponseId \? rebuildOpenAIProjectPrompt\(openAIUserPrompt,currentMembershipHistory\)/);
  assert.match(server,/historyForRebuild = !s.claudeSessionId \? currentMembershipHistory/);
  assert.match(server,/await requireHandoffWorkspace\(project\)/);
});

test("icon and color survive real project-store reload without crossing projects or changing provider identity",async()=>{
  const disk=memoryDisk(),store=makeStore(disk);
  const a=await store.create({name:"Primal",context:"private A",icon:"⚡",color:"pink"});
  const b=await store.create({name:"Noctan",context:"private B"});
  const key=providerProjectKey(a,{projectAssignedAt:stamp},"/project");
  const changed=await store.update(a.id,{icon:"🎮",color:"blue"});
  const reloaded=makeStore(disk);
  const fresh=await reloaded.get(a.id),other=await reloaded.get(b.id);
  assert.equal(fresh.icon,"🎮");assert.equal(fresh.color,"blue");assert.equal(fresh.context,"private A");
  assert.equal(other.icon,undefined);assert.equal(other.color,undefined);assert.equal(other.context,"private B");
  assert.equal(providerProjectKey(changed,{projectAssignedAt:stamp},"/project"),key);
  assert.deepEqual(await reloaded.update(a.id,{icon:"",color:""}).then(p=>[p.icon,p.color]),["",""]);
});
