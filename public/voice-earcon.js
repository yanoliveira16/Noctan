// Original, brief UI cues. The oscillator is routed only to the system audio
// destination, never to the recorded stream or transcription buffer.
const PREF = "noctan.voiceFeedback";
const START_HZ = [510, 640];
const STOP_HZ = [640, 460];
export function createVoiceFeedback({
  storage=globalThis.localStorage,
  makeContext=()=>new (globalThis.AudioContext||globalThis.webkitAudioContext)(),
  foreground=()=>document.visibilityState!=="hidden"&&document.hasFocus()
}={}){
  let enabled=true,context=null,sequence=0,current=null;
  try{enabled=storage?.getItem(PREF)!=="off";}catch{}
  const usable=()=>enabled&&foreground();
  function prime(){
    if(!usable())return;
    try{
      if(!context||context.state==="closed")context=makeContext();
      if(context.state==="suspended")context.resume()?.catch(()=>{});
    }catch{}
  }
  async function play(kind,record){
    if(!usable()||current!==record)return;
    try{
      prime();
      if(!context)return;
      if(context.state==="suspended")await context.resume();
      if(!usable()||current!==record||context.state!=="running")return;
      if(kind==="start"&&record.phase!=="capturing")return;
      if(kind==="stop"&&record.phase!=="closed")return;
      const hz=kind==="start"?START_HZ:STOP_HZ;
      const t=context.currentTime,duration=kind==="start"?.056:.069;
      const tone=context.createOscillator(),gain=context.createGain();
      tone.type="sine";
      tone.frequency.setValueAtTime(hz[0],t);
      tone.frequency.linearRampToValueAtTime(hz[1],t+duration);
      gain.gain.setValueAtTime(0,t);
      gain.gain.linearRampToValueAtTime(.035,t+.008);
      gain.gain.linearRampToValueAtTime(.023,t+duration*.6);
      gain.gain.linearRampToValueAtTime(0,t+duration);
      tone.connect(gain);gain.connect(context.destination);
      tone.onended=()=>{tone.disconnect();gain.disconnect();};
      tone.start(t);tone.stop(t+duration+.002);
    }catch{/* A disabled/blocked audio output must never prevent dictation. */}
  }
  function isCurrent(id){return current?.id===id&&["pending","capturing"].includes(current.phase);}
  return {
    prime,
    begin(){current={id:++sequence,phase:"pending",didStart:false,captured:false,audibleStop:false};prime();return current.id;},
    get currentId(){return current?.id??null;},
    get enabled(){return enabled;},
    get active(){return Boolean(current&&isCurrent(current.id));},
    get busy(){return Boolean(current&&current.phase!=="closed");},
    setEnabled(value){enabled=Boolean(value);try{storage?.setItem(PREF,enabled?"on":"off");}catch{}},
    isCurrent,
    captured(id){
      if(!isCurrent(id))return;
      current.phase="capturing";current.captured=true;
      if(!current.didStart){current.didStart=true;void play("start",current);}
    },
    // A fallback to another capture transport remains the same user session.
    interrupt(id){if(isCurrent(id)){current.phase="pending";current.captured=false;}},
    requestStop(id,{audible=true}={}){
      if(!isCurrent(id))return;
      current.audibleStop=Boolean(audible&&current.captured);
      current.phase="stopping";
    },
    finish(id){
      if(current?.id!==id||current.phase!=="stopping")return;
      const record=current;record.phase="closed";
      if(record.audibleStop){record.audibleStop=false;void play("stop",record);}
    },
    abort(id){if(current?.id===id){current.phase="closed";current.audibleStop=false;}}
  };
}

// A short click (including native keyboard activation) toggles the mic.
// Holding the pointer or Space starts after a clear threshold; release stops.
// Suppress only the matching native click, never a later user click.
export function bindVoiceButton(button,{start,stop,isActive,prime=()=>{},holdMs=320,setTimer=setTimeout,clearTimer=clearTimeout}){
  let press=null,suppress=false,suppressTimer=null;
  const clearPress=()=>{if(press?.timer!=null)clearTimer(press.timer);press=null;};
  const begin=(kind,id)=>{
    if(press||isActive())return;
    prime();
    const own={kind,id,held:false,timer:null};
    press=own;
    own.timer=setTimer(()=>{if(press!==own||isActive())return;own.held=true;start();},holdMs);
  };
  const finish=(kind,id,cancel=false)=>{
    if(!press||press.kind!==kind||press.id!==id)return;
    const held=press.held;clearPress();
    if(!held)return;
    suppress=true;
    if(suppressTimer!=null)clearTimer(suppressTimer);
    suppressTimer=setTimer(()=>{suppress=false;suppressTimer=null;},0);
    stop({audible:!cancel});
  };
  button.addEventListener("pointerdown",e=>{if(e.button===0&&e.isPrimary!==false){begin("pointer",e.pointerId);try{if(press)button.setPointerCapture(e.pointerId);}catch{}}});
  button.addEventListener("pointerup",e=>finish("pointer",e.pointerId));
  button.addEventListener("pointercancel",e=>finish("pointer",e.pointerId,true));
  button.addEventListener("lostpointercapture",e=>finish("pointer",e.pointerId,true));
  button.addEventListener("keydown",e=>{if(e.key===" "&&!e.repeat)begin("key","space");});
  button.addEventListener("keyup",e=>{if(e.key===" ")finish("key","space");});
  button.addEventListener("blur",()=>{if(press?.kind==="key")finish("key","space",true);});
  button.addEventListener("click",e=>{
    if(suppress){suppress=false;e.preventDefault();return;}
    if(isActive())stop();else{prime();start();}
  });
}
