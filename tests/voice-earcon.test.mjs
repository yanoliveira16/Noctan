import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createVoiceFeedback, bindVoiceButton } from "../public/voice-earcon.js";

function mockSound({foreground=()=>true,storage=new Map(),log=[]}={}){
  const destination={kind:"speaker"};let frequency,peak=0;
  const context={state:"running",currentTime:2,destination,
    createOscillator(){return {frequency:{setValueAtTime:h=>frequency=h,linearRampToValueAtTime(){}},connect(){},disconnect(){},start(){log.push({frequency,peak,kind:"tone"});},stop(t){assert.ok(t<=2.08);}};},
    createGain(){return {gain:{setValueAtTime(){},linearRampToValueAtTime:x=>peak=Math.max(peak,x)},connect:target=>assert.equal(target,destination),disconnect(){}}}
  };
  const feedback=createVoiceFeedback({makeContext:()=>context,foreground,storage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)}});
  return {feedback,context,log,storage};
}
test("original distinct soft start/end, actual capture only, duplicate events and fallback do not repeat",()=>{
 const {feedback,log}=mockSound();
 const id=feedback.begin();assert.equal(log.length,0);
 feedback.captured(id);feedback.captured(id);assert.equal(log.length,1);
 feedback.interrupt(id);feedback.captured(id);assert.equal(log.length,1);
 feedback.requestStop(id);assert.equal(log.length,1);
 feedback.finish(id);feedback.finish(id);assert.deepEqual(log.map(x=>x.frequency),[510,640]);
 assert.ok(log.every(x=>x.peak<=.035));
});
test("cancel/error/pending start/background/muted preference remain silent",()=>{
 let activeWindow=true;const {feedback,log,storage}=mockSound({foreground:()=>activeWindow});
 let id=feedback.begin();feedback.requestStop(id);feedback.finish(id);assert.equal(log.length,0);
 id=feedback.begin();feedback.abort(id);feedback.captured(id);assert.equal(log.length,0);
 id=feedback.begin();feedback.captured(id);feedback.requestStop(id,{audible:false});feedback.finish(id);assert.equal(log.length,1);
 activeWindow=false;id=feedback.begin();feedback.captured(id);feedback.requestStop(id);feedback.finish(id);assert.equal(log.length,1);
 activeWindow=true;feedback.setEnabled(false);assert.equal(storage.get("noctan.voiceFeedback"),"off");
 id=feedback.begin();feedback.captured(id);feedback.requestStop(id);feedback.finish(id);assert.equal(log.length,1);
 const fresh=mockSound({storage});assert.equal(fresh.feedback.enabled,false);
});
test("click/hold release/keyboard activate and pointer-cancel without duplicate native click",()=>{
 const handlers={},timers=new Map(),events=[];let active=false,seq=0;
 const button={addEventListener:(k,v)=>handlers[k]=v,setPointerCapture(){}};
 bindVoiceButton(button,{start:()=>{active=true;events.push("start");},stop:o=>{active=false;events.push(o?.audible===false?"cancel":"stop");},isActive:()=>active,setTimer:fn=>{timers.set(++seq,fn);return seq},clearTimer:id=>timers.delete(id)});
 const ev=(type,data={})=>handlers[type]({button:0,isPrimary:true,pointerId:2,key:" ",preventDefault(){},...data});
 const runTimer=()=>{const [id,fn]=[...timers][0];timers.delete(id);fn();};
 ev("click");ev("click");assert.deepEqual(events,["start","stop"]);
 ev("pointerdown");runTimer();ev("pointerup");ev("click");assert.deepEqual(events,["start","stop","start","stop"]);
 // consume guard-clear timer, then hold Space and its native release click
 runTimer();ev("keydown");runTimer();ev("keyup");ev("click");runTimer();
 assert.deepEqual(events,["start","stop","start","stop","start","stop"]);
 ev("pointerdown");runTimer();ev("pointercancel");assert.deepEqual(events.slice(-2),["start","cancel"]);
});
const app=readFileSync(new URL("../public/app.js",import.meta.url),"utf8").replace(/\r\n/g,"\n");
const flow=app.slice(app.indexOf("async function releaseStreamingMic()"),app.indexOf("stopDictationForSend = stopRecording;"));
function rendererFixture(){
 const log=[],{feedback}=mockSound({log});
 const classes=new Set(),els={"dictate":{classList:{contains:k=>classes.has(k),add:k=>classes.add(k),remove:k=>classes.delete(k)}},"prompt":{value:""},"runStatus":{textContent:""}};
 let grant,reject,stopped=0;
 const track={stop(){stopped++;log.push({kind:"micStopped"});}};
 const micPromise=new Promise((resolve,rej)=>{grant=()=>resolve({getTracks:()=>[track]});reject=()=>rej(Error("not allowed"));});
 const ws={readyState:1,send(value){if(typeof value==="string"&&JSON.parse(value).type==="finish")queueMicrotask(()=>ws.onmessage?.({data:JSON.stringify({type:"final",text:"ok"})}));},close(){ws.readyState=3;queueMicrotask(()=>ws.onclose?.());}};
 const node=()=>({connect(){},disconnect(){},gain:{value:0}});
 class CaptureContext{constructor(){this.state="running";this.sampleRate=16000;this.destination={};}createMediaStreamSource(){return node()}createScriptProcessor(){return node()}createGain(){return node()}async close(){this.state="closed";}}
 const scope={voiceFeedback:feedback,$:id=>els[id],location:{host:"mock"},takeWarmSttSocket:()=>({ws,ready:true}),navigator:{mediaDevices:{getUserMedia:()=>micPromise}},AudioContext:CaptureContext,WebSocket:{OPEN:1},resolveMic:async()=>{},beginVoiceVisual(){},endVoiceVisual(){},setVoicePrompt:(e,t)=>e.value=t,saveDraft(){},prewarmStt:async()=>{},startLegacyRecording:async()=>assert.fail("unexpected fallback"),stopLegacyRecording:async()=>{},setTimeout:()=>0,analyzeVoiceLevel(){},resampleAudio:s=>s[0]};
 const vars="let sttSocket=null,sttActive=false,sttEpoch=-1,viewEpoch=0,sttBase='',sttPartial='',voiceDiscard=false,sttReady=false,sttBuffered=[],sttBufferedBytes=0,sttFinishingBeforeReady=false,sttResolve=null,sttDone=null,audioProcessor=null,audioSource=null,microphoneStream=null,audioContext=null,speechRecognition=null,selectedMicId='default';\n";
 const fn=new Function(...Object.keys(scope),vars+flow+"\nreturn {startRecording,stopRecording};")(...Object.values(scope));
 return {log,fn,grant,reject,classes,get stopped(){return stopped}};
}
test("real renderer capture sends first cue only after permission/graph, second only after releasing mic",async()=>{
 const f=rendererFixture(),pending=f.fn.startRecording();await Promise.resolve();
 assert.deepEqual(f.log,[]);f.grant();await pending;
 assert.deepEqual(f.log.map(x=>x.kind),["tone"]);assert.ok(f.classes.has("recording"));
 await f.fn.stopRecording();assert.deepEqual(f.log.map(x=>x.kind),["tone","micStopped","tone"]);assert.equal(f.stopped,1);
 await f.fn.stopRecording();assert.equal(f.log.length,3);
});
test("real renderer release while permission pending stops late mic and plays neither cue; denial silent",async()=>{
 const f=rendererFixture(),pending=f.fn.startRecording();await Promise.resolve();await f.fn.stopRecording({audible:false});f.grant();await pending;
 assert.equal(f.stopped,1);assert.deepEqual(f.log.map(x=>x.kind),["micStopped"]);assert.equal(f.classes.has("recording"),false);
 const g=rendererFixture(),wait=g.fn.startRecording();await Promise.resolve();g.reject();await wait;assert.deepEqual(g.log,[]);
});
test("real SpeechRecognition fallback waits for native onaudiostart and user-confirmed end",async()=>{
 const {feedback,log}=mockSound();
 const classes=new Set(),els={"dictate":{classList:{contains:k=>classes.has(k),add:k=>classes.add(k),remove:k=>classes.delete(k)}},"prompt":{value:""},"runStatus":{textContent:""}};
 let recognition;
 class FakeSpeech{
   constructor(){recognition=this;}
   start(){}
   stop(){queueMicrotask(()=>this.onend());}
 }
 const source=app.slice(app.indexOf("function finishSpeechSession()"),app.indexOf("let sttSocket = null;"));
 const scope={$:id=>els[id],voiceFeedback:feedback,SpeechRecognitionAPI:FakeSpeech,updateSpeechPrompt(){},setTimeout:()=>0};
 const vars="let selectedMicId='default',speechEpoch=-1,viewEpoch=0,speechBase='',speechFinal='',speechLastError='',speechActive=false,speechRecognition=null,speechStopPromise=null,speechStopResolve=null;\n";
 const f=new Function(...Object.keys(scope),vars+source+"\nreturn {startLegacyRecording,stopLegacyRecording};")(...Object.values(scope));
 let id=feedback.begin();await f.startLegacyRecording(id);assert.equal(log.length,0);
 recognition.onaudiostart();recognition.onaudiostart();assert.equal(log.length,1);
 feedback.requestStop(id);await f.stopLegacyRecording(id);assert.deepEqual(log.map(x=>x.frequency),[510,640]);
 id=feedback.begin();await f.startLegacyRecording(id);recognition.onerror({error:"not-allowed"});recognition.onend();assert.equal(log.length,2);
});
