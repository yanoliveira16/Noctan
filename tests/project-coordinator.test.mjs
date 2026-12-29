import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {coordinatorId,coordinatorSession,proposeProjectTasks,dispatchPlan,assertBatchRun,projectBoard,coordinatorReport} from "../project-coordinator.mjs";
import {ProjectError,requireHandoffWorkspace} from "../projects.mjs";
import {isAuthorizedMobileProjectRequest} from "../mobile-project-access.mjs";

const now="2026-12-28T00:00:00.000Z";
const p={id:"A",name:"Primal",workspace:process.cwd(),repo:"yanoliveira16/primal-gods",updatedAt:now};
const model={provider:"openai",model:"gpt-test",effort:"low"};
const proposal={tasks:[{title:"Rede",prompt:"Conferir rede, sem deploy"},{title:"UI",prompt:"Testar UI"}]};
function fixture(){
  const sessions={},coordinator=coordinatorSession(p,sessions,now);
  sessions[coordinator.id]=coordinator;
  const tasks=proposeProjectTasks(p,coordinator,sessions,proposal,now);
  for(const t of tasks)sessions[t.id]=t;
  return {sessions,coordinator,tasks};
}
test("coordenador persistente, filhos reais idempotentes e nenhuma execução na proposta",()=>{
  const {sessions,coordinator,tasks}=fixture();
  assert.strictEqual(coordinatorSession(p,sessions),coordinator);
  assert.deepEqual(proposeProjectTasks(p,coordinator,sessions,proposal).map(t=>t.id),tasks.map(t=>t.id));
  assert.ok(tasks.every(t=>t.pendingPrompt&&!t.inFlight&&!t.messages.length&&t.projectParentId===coordinator.id));
  assert.throws(()=>proposeProjectTasks({...p,id:"B"},coordinator,sessions,proposal),{status:403});
  assert.throws(()=>proposeProjectTasks(p,coordinator,sessions,{tasks:[{title:"a",prompt:""}]}),{status:400});
  assert.throws(()=>proposeProjectTasks(p,coordinator,sessions,{tasks:Array(7).fill(proposal.tasks[0])}),{status:400});
});
test("autorização individualizada pelo lote com escopo, workspace, modelo e token",async()=>{
  const {sessions,coordinator,tasks}=fixture(), ids=tasks.map(t=>t.id);
  assert.throws(()=>dispatchPlan(p,coordinator,sessions,[ids[0],ids[0]],new Set(),model,false),{status:400});
  assert.throws(()=>dispatchPlan(p,coordinator,sessions,ids,new Set([ids[0]]),model,false),{status:409});
  const other={...tasks[0],id:"other",projectId:"B"};sessions.other=other;
  assert.throws(()=>dispatchPlan(p,coordinator,sessions,["other"],new Set(),model,false),{status:403});
  const items=dispatchPlan(p,coordinator,sessions,ids,new Set(),model,true,now,()=>"local-token");
  assert.equal(items.length,2);
  const s=tasks[0];s.projectDispatch=items[0].authorization;
  await assert.rejects(assertBatchRun(s,{},p,"openai",s.pendingPrompt),{status:403});
  await assert.rejects(assertBatchRun(s,{projectBatchToken:"local-token"},p,"anthropic",s.pendingPrompt),{status:403});
  await assert.rejects(assertBatchRun(s,{projectBatchToken:"local-token"},{...p,updatedAt:"changed"},"openai",s.pendingPrompt),{status:409});
  await assert.rejects(assertBatchRun(s,{projectBatchToken:"local-token"},p,"openai","outro prompt"),{status:403});
  assert.equal((await assertBatchRun(s,{projectBatchToken:"local-token"},p,"openai",s.pendingPrompt)).resumeOnRestart,true);
});
test("quadro deriva status reais, não vaza autorização, não inventa reset nem PR",()=>{
 const {sessions,coordinator,tasks}=fixture();
 tasks[1].pendingPrompt=null;tasks[1].inFlight={startedAt:now};tasks[1].projectDispatch={token:"secret"};
 sessions.completed={id:"completed",projectId:p.id,projectAssignedAt:now,projectLastRun:{status:"completed"},messages:[{at:now,role:"assistant",text:"https://github.com/yanoliveira16/primal-gods/pull/153 https://github.com/other/repo/pull/7",attachments:["proof.png","../bad"]}]};
 sessions.foreign={id:"foreign",projectId:"B",messages:[{at:now,text:"https://github.com/yanoliveira16/primal-gods/pull/999"}]};
 const board=projectBoard(p,sessions,{running:new Set([tasks[1].id]),waiting:new Set([tasks[1].id])});
 assert.equal(board.coordinatorId,coordinator.id);assert.equal(board.threads.find(t=>t.id===tasks[0].id).status,"waiting");
 assert.equal(board.threads.find(t=>t.id===tasks[1].id).status,"waiting");assert.equal(board.threads.find(t=>t.id==="completed").status,"completed");
 assert.deepEqual(board.pullRequests.map(pr=>pr.number),["153"]);assert.deepEqual(board.artifacts.map(a=>a.name),["proof.png"]);
 assert.equal(board.limit.resetAt,null);assert.ok(!JSON.stringify(board).includes("secret"));assert.ok(!board.threads.some(t=>t.id==="foreign"));
});
test("coordenador consulta só resultados dos próprios filhos e o estado sobrevive ao reload",()=>{
 const {sessions,coordinator,tasks}=fixture();const saved=JSON.parse(JSON.stringify(sessions));
 assert.equal(coordinatorSession(p,saved).id,coordinator.id);
 assert.deepEqual(proposeProjectTasks(p,saved[coordinator.id],saved,proposal).map(t=>t.id),tasks.map(t=>t.id));
 saved[tasks[0].id].pendingPrompt=null;saved[tasks[0].id].messages=[{at:now,role:"assistant",text:"Entregue: sk-ant-ABCDEF123456"}];saved[tasks[0].id].projectLastRun={status:"completed"};
 saved.alien={id:"alien",projectId:p.id,projectRole:"worker",projectParentId:"other",projectAssignedAt:now,messages:[{at:now,role:"assistant",text:"não incluir"}]};
 const report=coordinatorReport(p,saved[coordinator.id],saved);
 assert.equal(report.total,2);assert.equal(report.tasks.find(x=>x.id===tasks[0].id).status,"completed");
 assert.match(report.tasks.find(x=>x.id===tasks[0].id).result,/Entregue: \[redacted\]/);
 assert.doesNotMatch(JSON.stringify(report),/não incluir|ABCDEF/);
 assert.throws(()=>coordinatorReport({...p,id:"B"},coordinator,saved),{status:403});
});
test("rota real de lote: rejeita origem/modelo/duplicação e dispara /api/run duas vezes, só após autorização",async()=>{
  const src=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
  const part=src.slice(src.indexOf("function projectModel()"),src.indexOf("async function mergeMcpConfigs"));
  const fx=fixture(),active=new Map(),approvals=new Map(),projectStarting=new Set(),projectLaunching=new Set(),deletedSessions={};
  let saves=0;const requests=[];let release;
  const hold=new Promise(r=>release=r);
  const fetchMock=async(url,options)=>{requests.push({url,body:JSON.parse(options.body)});await hold;return {ok:true,body:{getReader:()=>({read:async()=>({done:true})})}};};
  const scope={config:{provider:"openai",openaiModel:model.model,effort:model.effort},sessions:fx.sessions,loadJson:async()=>fx.sessions,SESSIONS:"sessions",withoutDeletedSessions:s=>s,mergeSessions:(a,b)=>({...a,...b}),projects:{},
    selectedProject:async(_,id)=>{assert.equal(id,p.id);return p;},requireHandoffWorkspace,saveJson:async()=>{saves++;},ProjectError,proposeProjectTasks,coordinatorId,coordinatorSession,dispatchPlan,projectBoard,isProjectWorker:s=>s?.projectRole==="worker",BATCH_LIMIT:6,active,approvals,projectStarting,projectLaunching,deletedSessions,lastRunEndedWithBillingError:()=>false,
    HOST:"127.0.0.1",PORT:4177,isAuthorizedMobileProjectRequest,readBody:async req=>req.body,json:(_,status,body)=>({status,body}),fetch:fetchMock,process:{env:{OPENAI_API_KEY:"mock-key"}}};
  const handle=new Function(...Object.keys(scope),part+"\nreturn handleProjectBoard;")(...Object.values(scope));
  const call=(body,origin="http://127.0.0.1:4177")=>handle({method:"POST",headers:{origin},body},{},p.id,"dispatch");
  const body={ids:fx.tasks.map(t=>t.id),model,resumeOnRestart:true};
  assert.equal((await call(body,"http://wrong")).status,403);assert.equal(requests.length,0);
  await assert.rejects(call({...body,model:{...model,model:"wrong"}}),{status:409});assert.equal(requests.length,0);
  const accepted=await call(body);assert.equal(accepted.status,202);assert.equal(saves,1);
  assert.equal(requests.length,2);for(const r of requests){assert.equal(r.url,"http://127.0.0.1:4177/api/run");assert.ok(r.body.projectBatchToken);assert.equal(r.body.provider,"openai");}
  await assert.rejects(call(body),{status:409});assert.equal(requests.length,2);
  release();await new Promise(r=>setImmediate(r));assert.equal(projectLaunching.size,0);
});
test("entrada da UI, provider e servidor não inicia proposta quando apenas abre thread",()=>{
 const app=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
 const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
 const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
 assert.match(html,/id="projectBoardLaunch"/);assert.match(html,/id="projectBoardResume"/);
 assert.match(app,/s.pendingPrompt && s.projectRole==="worker"[\s\S]*?\} else if \(s.pendingPrompt/);
 assert.match(server,/await assertBatchRun\(sessions\[id\],body,runProject,provider,originalPrompt\)/);
 assert.match(server,/if\(isProjectWorker\(session\)\)return json\(res,409/);
 assert.match(server,/localTools: coordinatorRun/);assert.match(server,/createSdkMcpServer\(/);
 assert.match(server,/env:\{\.\.\.process\.env,ANTHROPIC_API_KEY:providerKey\}/);
 assert.match(server,/!isProjectWorker\(session\) \|\| session.projectResumeAllowed === true/);
});

test("merge real do armazenamento não ressuscita checkpoint terminado, inclusive quando chega cópia atrasada",()=>{
 const src=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
 const part=src.slice(src.indexOf("function mergeSessions("),src.indexOf("async function saveJson("));
 const merge=new Function("deletedSessions","mergeMessageLists","mergeProjectMembership",part+"\nreturn mergeSessions;")({},(a,b)=>[...a,...b],()=>({}));
 const id="worker",base={id,projectRole:"worker",projectResumeAllowed:true,updatedAt:"2026-12-28T00:00:00.000Z",projectLastRun:{status:"running"},inFlight:{startedAt:now}};
 const completed={...base,updatedAt:"2026-12-28T00:00:01.000Z",projectLastRun:{status:"completed"}};delete completed.inFlight;
 for(const [left,right] of [[base,completed],[completed,base],[completed,{...base,updatedAt:completed.updatedAt}]]){
   const persisted=JSON.parse(JSON.stringify(merge({[id]:left},{[id]:right})));
   assert.equal(persisted[id].inFlight,undefined);
   assert.equal(persisted[id].projectLastRun.status,"completed");
 }
 const newer={...base,updatedAt:"2026-12-28T00:00:02.000Z"};
 assert.ok(merge({[id]:completed},{[id]:newer})[id].inFlight);
});

test("erro/provider e stream real mascaram valores de teste, sem alterar ids, quota ou nomes",()=>{
 const src=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
 const secret="fake-custom-value-123456";
 const part=src.slice(src.indexOf("function sensitiveText("),src.indexOf("// A streaming assistant reply"));
 const emitter=src.slice(src.indexOf("function send(res, type, data)"),src.indexOf("let transcriberPromise"));
 const {sensitiveText,shortAgentError,send}=new Function("process","anthropicMainKey","anthropicBackupKey",part+"\n"+emitter+"\nreturn {sensitiveText,shortAgentError,send};")({env:{OPENAI_API_KEY:secret}},"fake-primary-key-0123","fake-backup-key-0456");
 const raw="usage limits; "+secret+" sk-testFAKE000001 Bearer fake123456789 fake-backup-key-0456";
 assert.match(shortAgentError(Error(raw)),/usage limits/);
 assert.doesNotMatch(sensitiveText(raw),/fake-custom-value|sk-testFAKE|fake123456789|fake-backup-key/);
 let output="";send({writableEnded:false,write:x=>output+=x},"error",{error:raw,id:"uuid-kept"});
 assert.match(output,/event: error/);assert.match(output,/uuid-kept/);assert.match(output,/usage limits/);
 assert.doesNotMatch(output,/fake-custom-value|sk-testFAKE|fake123456789|fake-backup-key/);
});

test("active retry clears stale billing presentation, explicit approval is distinguished from limits",()=>{
 const {sessions,coordinator,tasks}=fixture();
 const [a,b]=tasks;
 const board=projectBoard(p,sessions,{running:new Set([a.id]),waiting:new Set([a.id]),billing:new Set([a.id,b.id])});
 const ra=board.threads.find(t=>t.id===a.id),rb=board.threads.find(t=>t.id===b.id);
 assert.equal(ra.active,true);assert.equal(ra.awaitingUser,true);assert.equal(ra.billingBlocked,false);
 assert.equal(rb.awaitingUser,false);assert.equal(rb.billingBlocked,true);
});
