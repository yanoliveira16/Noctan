import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const server = readFileSync(new URL("../server.mjs", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const helpers = app.slice(app.indexOf("function historySignature"), app.indexOf("async function loadSession(id)"));
const summaryPoll = app.slice(app.indexOf("let summaryPollBusy"), app.indexOf("setInterval(() => refreshSessionSummaries"));
assert.ok(helpers && summaryPoll);

const clone = value => JSON.parse(JSON.stringify(value));
function fixture() {
  const initial = {id:"A",projectId:null,title:"Existing chat",updatedAt:"2026-12-28T00:00:00.000Z",messages:[
    {role:"user",text:"Original request",at:"initial"},
    {role:"assistant",text:"Previous response",at:"initial"},
  ],liveActive:false};
  const state = {current:"A",currentProjectId:null,loadingSession:false,running:false,remoteRunning:false,historySnapshot:null,
    renderedCounts:new Map(),agentSending:new Set(),agents:[],liveRuns:new Map(),sessions:[clone(initial)],attachments:[{name:"draft.png"}]};
  const sessions = new Map([["A",clone(initial)],["B",{id:"B",title:"Other",updatedAt:initial.updatedAt,messages:[{role:"assistant",text:"Other chat"}],liveActive:false}]]);
  const calls=[], timers=[], rows=[], prompt={value:"Estou digitando",selectionStart:3,selectionEnd:6};
  const chat={scrollTop:0,clientHeight:120,get scrollHeight(){return rows.length*100;},
    querySelectorAll(selector){return selector===".message" ? rows.slice() : rows.filter(row=>row.dataset.persistedNotice);}};
  const ui={chat,prompt,conversationTitle:{textContent:"Existing chat"},runStatus:{},cancel:{},send:{disabled:true}};
  function message(role,text,attachments,index) {
    const row={role,text,attachments,index,dataset:{},remove(){const i=rows.indexOf(this);if(i>=0)rows.splice(i,1);}};
    rows.push(row); chat.scrollTop=chat.scrollHeight; return row;
  }
  let detailWait=null, detailError=false, progressStarts=0, progressEnds=0;
  const request=async path=>{
    calls.push(path);
    if(path==="/api/sessions-summary") return [...sessions.values()].map(s=>({id:s.id,projectId:s.projectId||null,title:s.title,updatedAt:s.updatedAt,messageCount:s.messages.length,liveActive:s.liveActive}));
    const id=decodeURIComponent(path.split("/").at(-1));
    if(detailError){detailError=false;throw Error("temporary");}
    if(detailWait){const wait=detailWait;detailWait=null;await wait;}
    return clone(sessions.get(id));
  };
  const api=new Function("state","request","$","message","updateCost","sessionPrompts","updateSessions","show","ensureLiveRunMeta","restoreLiveProgress","renderProgressTasks","syncLiveSnapshot","setSessionAgents","endProgress","keepProgressLast","setTimeout","document","projectView","projectIdFromSession",
    "let viewEpoch=0,promptHistoryIndex=-1,sentPrompts=[],progressUI=null;\n"+helpers+"\n"+summaryPoll+
    "\nreturn {refreshSessionSummaries,syncIdleCurrentHistory,rememberHistory,historySignature,select(id){viewEpoch++;state.current=id;state.remoteRunning=false;},beginSend(){historySendVersion++;sendingViews.set(viewEpoch,1);},endSend(){sendingViews.delete(viewEpoch);},pendingPromptHistory(){return sentPrompts}};")(
      state,request,id=>ui[id],message,()=>{},s=>s.messages.filter(x=>x.role==="user").map(x=>x.text),()=>{},(el,yes)=>el.hidden=!yes,
      id=>{if(!state.liveRuns.has(id))state.liveRuns.set(id,{active:false});return state.liveRuns.get(id);},()=>{progressStarts++;},()=>{},()=>{},()=>{},()=>{progressEnds++;},()=>{},fn=>timers.push(fn),{hidden:false,activeElement:prompt},{isOpen:()=>false,find:()=>({}),refresh:async()=>{}},s=>s?.projectId||null);
  for(const [i,m] of initial.messages.entries()) message(m.role,m.text,[],i);
  api.rememberHistory(initial,"A");
  chat.scrollTop=0;
  function postNotice(text, timestamp="2026-12-28T00:09:01.000Z",id="A"){
    // Same authoritative mutation as POST /api/sessions/:id/notice: the
    // externally supplied notice is saved as system, not a user prompt/task.
    const s=sessions.get(id);
    const m={role:"system",text,at:timestamp,kind:"notice"};
    s.messages.push(m);s.updatedAt=m.at;return m;
  }
  function switchTo(id){api.select(id);rows.splice(0);const s=sessions.get(id);s.messages.forEach((m,i)=>message(m.role,m.text,[],i));api.rememberHistory(s,id);}
  function holdDetail(){let resolve;detailWait=new Promise(r=>resolve=r);return resolve;}
  return {api,state,sessions,calls,timers,rows,prompt,chat,ui,message,postNotice,switchTo,holdDetail,failDetail:()=>detailError=true,progressStarts:()=>progressStarts,progressEnds:()=>progressEnds};
}
const detailCalls = f => f.calls.filter(path=>path.startsWith("/api/sessions/"));

test("external POST notice while selected and idle is displayed once, preserving draft and reading position", async()=>{
  const f=fixture();
  await f.api.refreshSessionSummaries();
  assert.deepEqual(detailCalls(f),[]);
  f.postNotice("External system notice");
  await f.api.refreshSessionSummaries();
  assert.deepEqual(f.rows.map(r=>[r.role,r.text]),[["user","Original request"],["assistant","Previous response"],["system","External system notice"]]);
  assert.equal(f.prompt.value,"Estou digitando");assert.equal(f.prompt.selectionStart,3);assert.equal(f.prompt.selectionEnd,6);
  assert.deepEqual(f.state.attachments,[{name:"draft.png"}]);assert.equal(f.chat.scrollTop,0);
  assert.equal(f.state.renderedMessageCount,3);
  await f.api.refreshSessionSummaries();
  assert.equal(f.rows.length,3);assert.deepEqual(detailCalls(f),["/api/sessions/A"]);
});
test("message count detects same-millisecond append; near-bottom view follows it",async()=>{
  const f=fixture();f.chat.scrollTop=f.chat.scrollHeight-f.chat.clientHeight;
  f.postNotice("same stamp",f.sessions.get("A").updatedAt);
  await f.api.refreshSessionSummaries();
  assert.equal(f.rows.at(-1).text,"same stamp");assert.equal(f.chat.scrollTop,f.chat.scrollHeight);
});
test("an unselected conversation update only updates summary and does not fetch/render it",async()=>{
  const f=fixture();f.postNotice("not current",undefined,"B");
  await f.api.refreshSessionSummaries();
  assert.deepEqual(detailCalls(f),[]);assert.equal(f.rows.length,2);
  assert.equal(f.state.sessions.find(s=>s.id==="B").messageCount,2);
});
test("in-flight snapshot cannot cross session switch or duplicate overlapping summary poll",async()=>{
  const f=fixture();f.postNotice("belongs to A");const release=f.holdDetail();
  const work=f.api.refreshSessionSummaries();await Promise.resolve();await Promise.resolve();
  await f.api.refreshSessionSummaries();
  assert.equal(detailCalls(f).length,1);
  f.switchTo("B");release();await work;
  assert.deepEqual(f.rows.map(r=>r.text),["Other chat"]);assert.equal(f.prompt.value,"Estou digitando");
});
test("local send invalidates stale response even if it finishes before snapshot returns",async()=>{
  const f=fixture();f.postNotice("server notice");const release=f.holdDetail();
  const work=f.api.refreshSessionSummaries();await Promise.resolve();await Promise.resolve();
  f.api.beginSend();f.api.endSend();release();await work;assert.equal(f.rows.length,2);
  f.api.beginSend();await f.api.refreshSessionSummaries();assert.equal(f.rows.length,2);
  f.api.endSend();await f.api.refreshSessionSummaries();assert.equal(f.rows.at(-1).text,"server notice");
});
test("identical rendered model notice is reconciled instead of duplicated; edits refresh only history",async()=>{
  const f=fixture();const m=f.postNotice("model change");
  const row=f.message("system",m.text,[],null);row.dataset.persistedNotice=f.api.historySignature(m);
  await f.api.refreshSessionSummaries();assert.equal(f.rows.filter(r=>r.text===m.text).length,1);
  const s=f.sessions.get("A");s.messages[1].text="Edited response";s.updatedAt="2026-12-28T00:10:00.000Z";
  await f.api.refreshSessionSummaries();assert.equal(f.rows[1].text,"Edited response");assert.equal(f.rows.length,3);assert.equal(f.prompt.value,"Estou digitando");
});
test("external run attaches display-only, failed poll retries, finished snapshot keeps draft and never claims pendingPrompt",async()=>{
  const f=fixture();const s=f.sessions.get("A");s.liveActive=true;s.pendingPrompt="must NOT auto-run";
  await f.api.refreshSessionSummaries();assert.equal(f.state.remoteRunning,true);assert.equal(f.progressStarts(),1);assert.equal(f.timers.length,1);
  assert.equal(f.ui.send.disabled,false);assert.equal(f.prompt.disabled,false);
  f.failDetail();await f.timers.shift()();assert.equal(f.state.remoteRunning,true);assert.equal(f.timers.length,1);
  s.liveActive=false;f.postNotice("remote finished");
  await f.timers.shift()();assert.equal(f.state.remoteRunning,false);assert.equal(f.progressEnds(),1);
  assert.equal(f.rows.at(-1).text,"remote finished");assert.equal(f.prompt.value,"Estou digitando");
  assert.ok(f.calls.every(path=>path==="/api/sessions-summary"||path==="/api/sessions/A"));
});
test("failed idle request retries next poll; stale summary never fetches older history",async()=>{
  const f=fixture();f.postNotice("retry");f.failDetail();await f.api.refreshSessionSummaries();assert.equal(f.rows.length,2);
  await f.api.refreshSessionSummaries();assert.equal(f.rows.at(-1).text,"retry");
  const calls=detailCalls(f).length;
  await f.api.syncIdleCurrentHistory({id:"A",updatedAt:"2026-01-01T00:00:00.000Z",messageCount:1});
  assert.equal(detailCalls(f).length,calls);
});
test("wire contract: summary provides authoritative count, existing notice route stores system message, idle path does not claim work",()=>{
  assert.match(server,/view\.messageCount = view\.messages\.length; delete view\.messages/);
  assert.match(server,/const item = \{ role: "system", text: String\(text \|\| ""\)/);
  assert.match(server,/session\.messages\.push\(item\); session\.updatedAt = item\.at/);
  assert.match(app,/const summary = summaries.find\(item => item.id === state.current\)/);
  assert.match(app,/await syncIdleCurrentHistory\(summary\)/);
  assert.doesNotMatch(helpers,/claim-pending|\/api\/run|send\(\)/);
});

test("external project reassignment updates visible project metadata, without redirecting to another session",async()=>{
  const f=fixture();f.sessions.get("A").projectId="project-1";f.postNotice("moved");
  await f.api.refreshSessionSummaries();
  assert.equal(f.state.current,"A");assert.equal(f.state.currentProjectId,"project-1");
  f.sessions.get("B").projectId="another";
  await f.api.refreshSessionSummaries();
  assert.equal(f.state.currentProjectId,"project-1");
});
