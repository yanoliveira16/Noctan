// Presentation-only utilities. Never read provider data or prompt history.
export function resizeComposer(prompt) {
  if(!prompt || globalThis.CSS?.supports?.("field-sizing","content"))return;
  prompt.style.height="auto";
  const max=parseFloat(getComputedStyle(prompt).maxHeight)||180;
  prompt.style.height=Math.min(max,Math.max(44,prompt.scrollHeight))+"px";
  prompt.style.overflowY=prompt.scrollHeight>max?"auto":"hidden";
}
export function setVoicePrompt(prompt,next) {
  const before=prompt.value;
  if(before===next)return;
  const focused=prompt.ownerDocument.activeElement===prompt;
  const start=prompt.selectionStart,end=prompt.selectionEnd,dir=prompt.selectionDirection;
  const atEnd=start===before.length&&end===before.length;
  const scroll=prompt.scrollTop;
  prompt.value=next;
  if(focused){
    prompt.setSelectionRange(atEnd?next.length:Math.min(start,next.length),atEnd?next.length:Math.min(end,next.length),dir);
    if(!atEnd)prompt.scrollTop=scroll;
  }
  resizeComposer(prompt);
}
// The profile uses CSS bottom:100%, so it never depends on JS for direction.
export function profilePopoverBounds(rect,viewportWidth,viewportHeight){
  const margin=10, gap=6, chromeHeight=32;
  const left=Math.max(margin,Math.min(rect.left,viewportWidth-margin-1));
  const width=Math.max(0,Math.min(250,viewportWidth-left-margin));
  const bottom=Math.max(chromeHeight,Math.min(viewportHeight-margin,rect.top-gap));
  const height=Math.max(0,bottom-chromeHeight-margin);
  return {width,height};
}
export function mountUiRefinements(doc=document) {
  const prompt=doc.getElementById("prompt");
  prompt?.addEventListener("input",()=>resizeComposer(prompt));
  if(prompt&&!globalThis.CSS?.supports?.("field-sizing","content")){
    let previousWidth=-1;const observer=new ResizeObserver(entries=>{const width=entries[0]?.contentRect.width;if(width!==previousWidth){previousWidth=width;resizeComposer(prompt);}});observer.observe(prompt.parentElement);
  }
  resizeComposer(prompt);
  const more=doc.getElementById("shellMore"),search=doc.getElementById("shellSearchBtn"),wrap=doc.getElementById("shellSearchWrap");
  const menu=more?.querySelector(".shellSidePopover");
  const anchor=(panel,button)=>{
    if(!panel||!button)return;
    const rect=button.getBoundingClientRect(),width=Math.min(272,innerWidth-24);
    if(panel===menu&&panel.classList.contains("profilePopover")){
      const bounds=profilePopoverBounds(rect,innerWidth,innerHeight);
      panel.style.width=bounds.width+"px";
      panel.style.maxHeight=bounds.height+"px";
      return;
    }
    const right=rect.right+8;
    panel.style.left=Math.max(12,right+width<=innerWidth?right:Math.min(innerWidth-width-12,rect.left+16))+"px";
    panel.style.top=Math.max(40,Math.min(rect.top,innerHeight-panel.offsetHeight-12))+"px";
  };
  more?.addEventListener("toggle",()=>{
    more.querySelector("summary")?.setAttribute("aria-expanded",String(more.open));
    if(more.open){if(!wrap.hidden)search.click();anchor(menu,more.querySelector("summary"));}
  });
  menu?.addEventListener("click",event=>{
    if(event.target.closest("button")&&!event.target.closest(".profileNameEditor"))more.open=false;
  });
  search?.addEventListener("click",()=>queueMicrotask(()=>{if(!wrap.hidden){if(more)more.open=false;anchor(wrap,search);}}));
  doc.addEventListener("pointerdown",event=>{
    if(more?.open&&!more.contains(event.target))more.open=false;
    if(wrap&&!wrap.hidden&&!wrap.contains(event.target)&&!search.contains(event.target)&&!doc.getElementById("sessions")?.contains(event.target))search.click();
  });
  doc.addEventListener("keydown",event=>{
    if(event.key!=="Escape")return;
    if(more?.open){more.open=false;more.querySelector("summary")?.focus();}
    if(wrap&&!wrap.hidden){search.click();search.focus();}
  });
  window.addEventListener("resize",()=>{if(more?.open)anchor(menu,more.querySelector("summary"));if(wrap&&!wrap.hidden)anchor(wrap,search);resizeComposer(prompt);});
}
export function videoSourceAllowed(src) {
  return /^\/api\/attachments\/[A-Za-z0-9._-]+\.(?:mp4|webm)$/i.test(src)||/^data:video\/(?:mp4|webm);base64,[A-Za-z0-9+/=]+$/i.test(src);
}
export function createInlineVideo(doc,src,name) {
  if(!videoSourceAllowed(src))return null;
  const wrapper=doc.createElement("div");wrapper.className="messageVideoAttachment";
  const video=doc.createElement("video");video.controls=true;video.playsInline=true;video.muted=true;video.preload="metadata";video.src=src;video.setAttribute("aria-label",name||"Vídeo anexado");
  // Only play local, authorized media when visible. Never play audio automatically.
  if(typeof IntersectionObserver==="function"){
    let started=false;
    let observer=new IntersectionObserver(entries=>{
      for(const entry of entries){
        if(!video.isConnected){observer.disconnect();return;}
        if(entry.isIntersecting&&entry.intersectionRatio>=.6&&!started){started=true;video.play()?.catch(()=>{});}
        else if(!entry.isIntersecting&&video.muted)video.pause();
      }
    },{threshold:[0,.6]});
    observer.observe(video);
    video.addEventListener("ended",()=>observer.disconnect(),{once:true});
  }
  const caption=doc.createElement("a");caption.className="messageVideoDownload";caption.href=src;caption.download=name||"video";caption.textContent=name||"Baixar vídeo";
  wrapper.append(video,caption);return wrapper;
}
