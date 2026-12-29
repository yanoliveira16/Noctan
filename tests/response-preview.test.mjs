import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { createTextPreview, createClaudeTextPreview, safeStreamingPreview } from "../response-preview.mjs";
import { runOpenAI } from "../openai-provider.mjs";

const redact = (value) => value.replace(/\b(?:sk-ant-|sk-|ghp_)[A-Za-z0-9_\-]{8,}/gi,"[REDACTED]").replace(/\bBearer\s+[A-Za-z0-9._~+\/\-]{8,}/gi,"Bearer [REDACTED]").replaceAll("multi word secret", "[REDACTED]");
test("split configured credentials and Bearer/generic token stay withheld", () => {
  const examples = ["Ok sk-ant-123456789012345 next", "Ok Bearer 123456789abcdef next", "Ok multi word secret next"];
  for (const full of examples) for (let n = 0; n <= full.length; n++) {
    const safe = safeStreamingPreview(full.slice(0,n), redact, ["multi word secret"]);
    assert.doesNotMatch(safe, /1234|multi|word|secret/);
  }
});
test("Claude streams only parent output text incrementally; no tool input or reasoning; per-run isolated", async () => {
  const eventsA=[], eventsB=[];
  const begin=performance.now();
  const view = events => createTextPreview({ emit: text=>events.push({text,ms:performance.now()-begin}), redact, known:()=>[], interval:0 });
  const a=view(eventsA), b=view(eventsB);
  const ca=createClaudeTextPreview(a.update), cb=createClaudeTextPreview(b.update);
  const event=(type,extra={},outer={}) => ({type:"stream_event",parent_tool_use_id:null,event:{type,...extra},...outer});
  ca(event("message_start")); cb(event("message_start"));
  ca(event("content_block_start",{index:0,content_block:{type:"thinking",thinking:"PRIVATE"}}));
  ca(event("content_block_delta",{index:0,delta:{type:"thinking_delta",thinking:"PRIVATE"}}));
  ca(event("content_block_start",{index:1,content_block:{type:"text",text:""}}));
  cb(event("content_block_start",{index:0,content_block:{type:"text",text:""}}));
  await delay(30);
  ca(event("content_block_delta",{index:1,delta:{type:"text_delta",text:"Tá bom, "}}));
  cb(event("content_block_delta",{index:0,delta:{type:"text_delta",text:"Outro projeto. "}}));
  ca(event("content_block_delta",{index:1,delta:{type:"text_delta",text:"SUBAGENT "}}, {parent_tool_use_id:"1"}));
  await delay(75);
  ca(event("content_block_delta",{index:1,delta:{type:"text_delta",text:"vou conferir. "}}));
  assert.equal(eventsA[0].text,"Tá bom, ");
  assert.ok(eventsA[0].ms<1000);
  console.log("Claude mock first visible text:", eventsA[0].ms.toFixed(1), "ms");
  assert.equal(eventsA.at(-1).text,"Tá bom, vou conferir. ");
  assert.deepEqual(eventsB.map(x=>x.text),["Outro projeto. "]);
});
function fakeOpenAI(turns, calls, signal, wait = 35) {
  return () => ({ responses:{stream(args, opts) {
    const turn = turns[calls.length]; calls.push(args);
    assert.equal(opts.signal,signal);
    return {
      async *[Symbol.asyncIterator]() {
        yield {type:"response.reasoning_text.delta",delta:"PRIVATE"};
        await delay(wait); yield {type:"response.output_text.delta",delta:"Tá bom, "};
        await delay(wait); yield {type:"response.output_text.delta",delta:"vou conferir. "};
      },
      async finalResponse() { return turn; },
    };
  } } });
}
test("OpenAI mock uses one streamed request per actual provider turn, acknowledgement before a tool and final text once", async () => {
  const calls=[], preview=[], text=[], tools=[], closed=[];
  const begin=performance.now(); const ctrl=new AbortController();
  const result=await runOpenAI({apiKey:"mock",model:"mock",effort:"low",prompt:"Confira",previousResponseId:"old",instructions:"context",signal:ctrl.signal,
    createClient:fakeOpenAI([
      {id:"r1",status:"completed",output_text:"Tá bom, vou conferir.",output:[{type:"function_call",name:"test",call_id:"c",arguments:"{}"}]},
      {id:"r2",status:"completed",output_text:"Tudo certo.",output:[]},
    ],calls,ctrl.signal),
    connectTools:async()=>({tools:[],call:async()=>"ok",close:async()=>closed.push(true)}),
    approve:async()=>true,onTool:name=>tools.push(name),
    onPreview:t=>preview.push({t,ms:performance.now()-begin}),
    onText:async t=>text.push(t),
  });
  assert.equal(calls.length,2); assert.equal(calls[0].previous_response_id,"old"); assert.equal(calls[1].previous_response_id,"r1");
  assert.ok(preview[0].ms<1000); console.log("OpenAI mock first text:", preview[0].ms.toFixed(1), "ms"); assert.equal(preview[0].t,"Tá bom, ");
  assert.deepEqual(text,["Tá bom, vou conferir.","Tudo certo."]); assert.equal(result.text,"Tá bom, vou conferir.\nTudo certo.\n");
  assert.deepEqual(tools,["test"]); assert.equal(closed.length,1);
});
test("OpenAI absent or cancelled provider doesn't produce fake success, closes MCP connection", async () => {
  for (const scenario of ["offline","abort","failed"]) {
    const ctrl = new AbortController();let closed=false,committed=0;
    const calls=[];
    const opts={apiKey:"mock",prompt:"test",signal:ctrl.signal, connectTools:async()=>({tools:[],close:async()=>{closed=true;}}), onText:()=>committed++};
    if(scenario==="offline")opts.createClient=()=>({responses:{stream(){throw Error("offline");}}});
    else opts.createClient=fakeOpenAI([{status:"failed",error:{message:"rate limit"}}],calls,ctrl.signal);
    if(scenario==="abort")ctrl.abort();
    await assert.rejects(runOpenAI(opts));
    assert.equal(committed,0);assert.equal(closed,true);
  }
});
test("real send() immediately shows factual local status before awaiting dictation or slow provider", async () => {
  const src=readFileSync(new URL("../public/app.js",import.meta.url),"utf8").replace(/\r\n/g,"\n");
  const code=src.slice(src.indexOf("async function send() {"),src.indexOf("\nfunction lines(id)"));
  let resolveDictation; const gate=new Promise(r=>resolveDictation=r);
  const els=new Map(), state={current:null,currentProjectId:null,running:false,remoteRunning:false,loadingSession:false,resumeInterrupted:false,editReplayIndex:null,attachments:[],provider:"openai",liveRuns:new Map()};
  const $=id=>{if(!els.has(id))els.set(id,{value:id==="prompt"?"Test":"",replaceChildren(){},textContent:""});return els.get(id)};
  let calls=0;
  const stubs={state,$,stopDictationForSend:()=>gate,fetch:async()=>{calls++;throw Error("should be cancelled before provider")}};
  const fn=new Function(...Object.keys(stubs),"let viewEpoch=0,historySendVersion=0,sendingViews=new Map();\n"+code+"\nreturn {send,switchView:()=>viewEpoch++};")(...Object.values(stubs));
  const started=performance.now(), pending=fn.send();
  assert.equal($("runStatus").textContent,"Preparando sua mensagem...");
  const time=performance.now()-started;
  assert.ok(time<1000); console.log("Renderer local delivery status:",time.toFixed(2),"ms");
  fn.switchView();resolveDictation();await pending;
  assert.equal(calls,0);
});

test("real send stream renders preview before final, retains one canonical bubble; ignores late events from other view",async()=>{
  const src=readFileSync(new URL("../public/app.js",import.meta.url),"utf8").replace(/\r\n/g,"\n");
  const code=src.slice(src.indexOf("async function send() {"),src.indexOf("\nfunction lines(id)"));
  for (const switched of [false,true]) {
    const bubbles=[], els=new Map(), states=[];
    const state={current:null,currentProjectId:null,running:false,remoteRunning:false,loadingSession:false,resumeInterrupted:false,editReplayIndex:null,attachments:[],provider:"anthropic",liveRuns:new Map()};
    const $=id=>{if(!els.has(id))els.set(id,{value:id==="prompt"?"Teste":"",replaceChildren(){},textContent:""});return els.get(id)};
    const message=(role,text)=>{const e={role,rawText:text,isConnected:true,dataset:{},remove(){this.isConnected=false;}};bubbles.push(e);return e;};
    const packets=[["start",{sessionId:"S"}],["text_preview",{text:"Tá bom, "}],["text_preview",{text:"Tá bom, vou conferir. "}],["text",{text:"Tá bom, vou conferir."}],["done",{}]];
    let i=0;let actual;
    const fetch=async()=>({ok:true,body:{getReader:()=>({read:async()=>{
      if(i===2) {
        assert.ok(bubbles.some(b=>b.dataset.streamPreview==="true"&&b.isConnected&&b.display==="Tá bom, "));
        if(switched){state.current="other";actual.switchView();}
      }
      if(i===packets.length)return {done:true};
      const [type,data]=packets[i++];
      return {done:false,value:new TextEncoder().encode("event: "+type+"\ndata: "+JSON.stringify(data)+"\n\n")};
    }})}});
    const stubs={state,$,fetch,request:async()=>({liveActive:false}),setRunning:x=>state.running=x,stopDictationForSend:async()=>{},resetPromptNavigation(){},saveDraft(){},renderAttachments(){},showReplyDraft(){},replyRequest:q=>q, projectRunFields:()=>({}),message,ensureLiveRunMeta:()=>null,beginProgress(){},updateProgress:x=>states.push(x),pollLiveSnapshot(){},refresh:async()=>{},loadSession:async()=>{},endProgress(){},show(){},addProgressEvent(){},keepProgressLast(){},recordLiveRunEvent(){},renderMarkdown:(bubble,text)=>bubble.display=text,document:{querySelectorAll:()=>bubbles.filter(b=>b.isConnected&&b.role==="assistant")}};
    actual=new Function(...Object.keys(stubs),"let viewEpoch=0,historySendVersion=0,sendingViews=new Map(),sentPrompts=[],assistantSegmentEpoch=0,progressStarted=0,draftKey='new',promptDrafts={},attachmentDrafts=new Map(),runAbort=null;\n"+code+"\nreturn {send,switchView:()=>viewEpoch++};")(...Object.values(stubs));
    await actual.send();
    assert.equal(bubbles.filter(b=>b.isConnected&&b.dataset.streamPreview).length,0);
    if(switched)assert.equal(bubbles.filter(b=>b.isConnected&&b.role==="assistant").length,0);
    else assert.deepEqual(bubbles.filter(b=>b.isConnected&&b.role==="assistant").map(b=>b.display),["Tá bom, vou conferir."]);
  }
});
