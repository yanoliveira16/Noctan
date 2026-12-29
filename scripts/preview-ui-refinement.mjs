// Preview local do painel com a interface real e dados inteiramente fictícios.
// Não importa server.mjs, não lê config/chaves, não chama IA e não usa rede externa.
// Uso: node scripts/preview-project-board.mjs /caminho/noctan-project-board.png
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
const publicDir=fileURLToPath(new URL("../public/",import.meta.url));
const files=new Map([["/projects.js","text/javascript"],["/ui-refinement.js","text/javascript"],["/project-import.js","text/javascript"],["/style.css","text/css"],["/noctan-mark.png","image/png"]]);
const mock=String.raw`
import {createProjectsView} from "/projects.js";
import {mountUiRefinements,setVoicePrompt,createInlineVideo} from "/ui-refinement.js";
const savedAppearance=JSON.parse(localStorage.getItem("mock-appearance")||"{}");
const project={id:"pg",name:"Primal Gods · EXEMPLO",...savedAppearance,workspace:"D:/PrimalGods",effectiveWorkspace:"D:/PrimalGods",workspaceConnected:true,repo:"exemplo/primal-gods",shareThreadContext:true,instructions:"Preservar visuais, revisar antes de juntar.",context:"Ultrapassar 60 FPS no Ultra. Projeto local — somente dados fictícios."};
const projects=[{id:"client-a",name:"Projeto cliente A",workspaceConnected:true},{id:"client-b",name:"Projeto cliente B",workspaceConnected:false},{id:"mh",name:"Machine Hunters",workspaceConnected:true},{id:"pirates",name:"Pirates of the Black Tide",workspaceConnected:true},project,{id:"noctan",name:"Noctan",workspaceConnected:true}];
localStorage.setItem("noctan.pinnedProjects",JSON.stringify(projects.map(p=>p.id)));
const model={provider:"openai",model:"modelo-de-teste",effort:"low"};
const minuteAgo=m=>new Date(Date.now()-m*60000).toISOString(),now=minuteAgo(0);
const threads=[
 {id:"project-coordinator-pg",title:"Coordenador",role:"coordinator",status:"idle",updatedAt:now},
 {id:"w1",title:"Revisar sincronização em rede",role:"worker",status:"waiting",queued:true,pendingPrompt:"Revisar a sincronização sem publicar servidor.",updatedAt:minuteAgo(8)},
 {id:"w2",title:"Corrigir construção do celeiro",role:"worker",status:"running",active:true,updatedAt:minuteAgo(6)},
 {id:"w3",title:"Otimização Ultra e medição real",role:"worker",status:"running",active:true,updatedAt:minuteAgo(21)},
 {id:"w4",title:"Revisar campanha dupla",role:"worker",status:"running",active:true,updatedAt:minuteAgo(16)},
 {id:"w5",title:"Conferir mapas depois da captura",role:"worker",status:"idle",interrupted:true,updatedAt:minuteAgo(5)},
 {id:"w6",title:"Auditoria da campanha",role:"worker",status:"completed",runStatus:"completed",updatedAt:minuteAgo(42)},
 {id:"w7",title:"Conferir menu de partida",role:"worker",status:"completed",runStatus:"completed",updatedAt:minuteAgo(38)}];
const sessions=[...threads.map(t=>({...t,projectId:"pg",projectRole:t.role,liveActive:t.active})),{id:"normal",title:"Conversa de exemplo",projectId:null}];
const board={projectId:"pg",coordinatorId:"project-coordinator-pg",threads,model,limit:{blocked:0,resetAt:null},pullRequests:[
 {number:"42",url:"https://github.com/exemplo/primal-gods/pull/42",sessionId:"w2",state:"MERGED",checkedAt:now,isDraft:false},
 {number:"43",url:"https://github.com/exemplo/primal-gods/pull/43",sessionId:"w2",state:"MERGED",checkedAt:now,isDraft:false},
 {number:"44",url:"https://github.com/exemplo/primal-gods/pull/44",sessionId:"w3",state:"OPEN",checkedAt:now,isDraft:false},
 {number:"45",url:"https://github.com/exemplo/primal-gods/pull/45",sessionId:"w5",state:"UNKNOWN",checkedAt:null},
 {number:"46",url:"https://github.com/exemplo/primal-gods/pull/46",sessionId:"w6",state:"MERGED",checkedAt:now,isDraft:false}],artifacts:[
 {name:"visao-exemplo.png",url:"/api/attachments/visao-exemplo.png",sessionId:"w2"},
 {name:"analise-exemplo.png",url:"/api/attachments/analise-exemplo.png",sessionId:"w3"},
 {name:"relatorio-exemplo.pdf",url:"/api/attachments/relatorio-exemplo.pdf",sessionId:"w5"},
 ...Array.from({length:20},(_,i)=>({name:"preview-"+i+".png",url:"/api/attachments/preview-"+i+".png",sessionId:"project-coordinator-pg"})),{name:"sample.webm",url:"/api/attachments/sample.webm",sessionId:"project-coordinator-pg"}]};
const normalMode=new URL(location.href).searchParams.get("normal")==="1";
const calls=[];window.__previewCalls=calls;
let current=normalMode?"normal":"project-coordinator-pg";
const request=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;calls.push({url,body});
 if(url.endsWith("/pg")&&options.method==="PATCH"){Object.assign(project,body);localStorage.setItem("mock-appearance",JSON.stringify({name:project.name,icon:project.icon,color:project.color}));return project;}
 if(url==="/api/projects")return projects;
 if(url.endsWith("/board"))return board;
 if(url.endsWith("/coordinator"))return {projectId:"pg",sessionId:"project-coordinator-pg"};
 if(url.endsWith("/dispatch"))return {accepted:body.ids,projectId:"pg",model};
 if(url.endsWith("/pg"))return project;
 throw Error("Rota fora do mock");
};
const view=createProjectsView({request,sessions:()=>sessions,currentSession:()=>current,currentProjectId:()=>current==="normal"?null:"pg",globalWorkspace:()=>"",
 openSession:id=>{current=id;view.render();},startSession(){},deleteSession(){},assigned(){},isBusy:()=>false,confirmAction:()=>true});
const $=id=>document.getElementById(id);
$("conversationTitle").textContent=normalMode?"Conversa · EXEMPLO":"Primal Gods · EXEMPLO";
$("workspaceLabel").textContent=normalMode?"Workspace fictício":"D:/PrimalGods · ambiente fictício";
$("modelBtnLabel").textContent="Modelo de exemplo";$("effortLabel").textContent="Baixo";
$("chat").replaceChildren();
for(const [role,text,attachment] of [
 ["user","Organize as tarefas desse projeto e mantenha tudo que já foi aprovado."],
 ["assistant","Separei o trabalho em threads do projeto. As três frentes em execução são a construção do celeiro, a medição do Ultra e a revisão da campanha dupla.\n\nO coordenador acompanha os estados reais e os PRs citados em cada conversa; a próxima proposta de rede espera seu comando para iniciar."],
 ["user","Mostra também os arquivos de cada tarefa.","/api/attachments/visao-exemplo.png"],
 ["user","Beleza. Quero conseguir ver quem está trabalhando, abrir a conversa e aprovar só o que estiver pronto. Não muda os nossos visuais aprovados."],
 ["assistant","Combinado. O painel reúne as threads do mesmo projeto, seus anexos e os PRs cujo status foi conferido. O conteúdo aqui é um EXEMPLO com dados fictícios; nenhuma IA e nenhuma tarefa real foram iniciadas."]]){
 const message=document.createElement("div");message.className="message "+role;
 const body=document.createElement("div");body.className="messageText";body.textContent=text;message.append(body);
 if(attachment){const gallery=document.createElement("div");gallery.className="messageAttachmentGallery";const img=document.createElement("img");img.src=attachment;img.alt="Artefato fictício de exemplo";gallery.append(img);message.append(gallery);}
 $("chat").append(message);
}
window.__previewProjectView=view;await view.refresh();view.render();
mountUiRefinements();
window.__setVoice=text=>setVoicePrompt($("prompt"),text);
const video=createInlineVideo(document,"/api/attachments/sample.webm","sample.webm");$("chat").append(video);

`;
const html=(await readFile(join(publicDir,"index.html"),"utf8")).replace('<script type="module" src="/app.js"></script>','<script type="module">'+mock+'</script>').replace('<script type="module" src="/connectors.js"></script>','');
const server=http.createServer(async(req,res)=>{if(req.url==="/"||req.url==="/?normal=1"){res.writeHead(200,{"content-type":"text/html; charset=utf-8"});res.end(html);return;}
 if(req.url==="/api/attachments/sample.webm"){const bytes=await readFile(process.env.NOCTAN_TEST_VIDEO);res.writeHead(200,{"content-type":"video/webm","content-length":bytes.length});res.end(bytes);return;}
 if(["/api/attachments/visao-exemplo.png","/api/attachments/analise-exemplo.png"].includes(req.url)||/^\/api\/attachments\/preview-\d+\.png$/.test(req.url)){res.writeHead(200,{"content-type":"image/svg+xml"});res.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140"><rect width="240" height="140" fill="#191b20"/><rect x="7" y="7" width="226" height="22" rx="3" fill="#303542"/><rect x="7" y="38" width="73" height="82" rx="3" fill="#373c43"/><rect x="87" y="38" width="146" height="82" rx="3" fill="#252d32"/><path d="M92 100 112 90 133 96 153 65 174 72 196 48 226 57" stroke="#d6a93b" stroke-width="2" fill="none"/><text x="14" y="22" fill="#ddd" font-size="10">MOCK · EXEMPLO</text></svg>');return;}
 if(!files.has(req.url)){res.writeHead(404).end();return;}
 res.writeHead(200,{"content-type":files.get(req.url)});res.end(await readFile(join(publicDir,req.url.slice(1))));});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.NOCTAN_PREVIEW_CHROMIUM?{executablePath:process.env.NOCTAN_PREVIEW_CHROMIUM}:{}),args:["--no-sandbox","--disable-dev-shm-usage"]});
 const page=await browser.newPage({viewport:{width:1920,height:1380}});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto("http://127.0.0.1:"+server.address().port);
 await page.locator("#projectBoardContent .boardThread").first().waitFor();
 const prompt=page.locator("#prompt"),h=async()=>prompt.evaluate(e=>e.getBoundingClientRect().height);
 const short=await h();
 await prompt.fill("Primeira linha\nSegunda linha\nTerceira linha\nQuarta linha");
 const tall=await h();assert.ok(tall>short+32,[short,tall].join(" "));
 await prompt.evaluate(e=>e.setSelectionRange(3,5));
 await page.evaluate(()=>window.__setVoice("texto\n"+("transcrição longa " .repeat(180))));
 const limited=await h();assert.ok(limited<=241&&limited>=tall);
 assert.equal(await prompt.evaluate(e=>e.selectionStart),3);assert.equal(await prompt.evaluate(e=>e.selectionEnd),5);
 assert.ok(await prompt.evaluate(e=>e.scrollHeight>e.clientHeight));
 await prompt.fill("");assert.ok(await h()<=short+2);
 const navHeight=await page.locator(".shellNav").evaluate(e=>e.getBoundingClientRect().height);
 await page.locator("#shellMore summary").click();
 const geometry=await page.evaluate(()=>({menu:document.querySelector(".shellSidePopover").getBoundingClientRect().bottom,trigger:document.querySelector("#profileTrigger").getBoundingClientRect().top,height:document.querySelector(".shellNav").getBoundingClientRect().height}));
 assert.ok(geometry.menu<=geometry.trigger);assert.equal(geometry.height,navHeight);
 await page.keyboard.press("Escape");
 await page.locator("#shellSearchBtn").click();
 assert.ok(await page.locator("#shellSearchWrap").evaluate(e=>e.getBoundingClientRect().left>=document.querySelector(".sidebar").getBoundingClientRect().right));
 await page.keyboard.press("Escape");
 assert.equal(await page.locator(".headerRight #pcControllerBtn").count(),0);assert.equal(await page.locator(".sidebarbottom #pcControllerBtn").count(),1);
 await page.locator("#projectCustomizeBtn").click();
 await page.locator("#projectField_name").fill("Primal personalizado");
 await page.locator("#projectField_icon").fill("⚡");await page.locator("#projectField_color").selectOption("purple");
 await page.locator("#projectEditorSubmit").click();
 await page.waitForFunction(()=>document.querySelector("#threadProjectBadge").textContent==="Primal personalizado");
 assert.equal(await page.locator("#threadProjectBadge").getAttribute("data-project-icon"),"⚡");
 assert.ok(await page.locator(".projectNavMark.projectColor-purple").count()===1);
 await page.reload();await page.locator("#threadProjectBadge").filter({hasText:"Primal personalizado"}).waitFor();assert.equal(await page.locator("#threadProjectBadge").getAttribute("data-project-icon"),"⚡");
 const strip=page.locator(".boardArtifactStrip").first();
 const carousel=await strip.evaluate(e=>({w:e.scrollWidth,h:e.clientHeight,viewport:e.clientWidth,wrap:getComputedStyle(e).flexWrap,cards:[...e.children].map(c=>c.getBoundingClientRect().top)}));
 assert.ok(carousel.w>carousel.viewport*2&&carousel.wrap==="nowrap"&&Math.max(...carousel.cards)-Math.min(...carousel.cards)<2);
 const clip=page.locator(".messageVideoAttachment video");
 await clip.evaluate(e=>{e.scrollIntoView();});
 await page.waitForFunction(()=>{const v=document.querySelector(".messageVideoAttachment video");return v.readyState>=2&&v.duration>0;});
 assert.equal(await clip.evaluate(e=>e.muted&&e.controls),true);
 await clip.evaluate(e=>e.pause());assert.equal(await clip.evaluate(e=>e.paused),true);
 await clip.evaluate(e=>e.play());assert.equal(await clip.evaluate(e=>!e.paused),true);
 await clip.evaluate(e=>e.pause());
 for(const size of [{width:1920,height:1080},{width:1150,height:800},{width:870,height:720}]){
  await page.setViewportSize(size);
  if(size.width<920)await page.locator("#projectBoardClose").click();
  await prompt.fill("Linha 1\nLinha 2\nLinha 3\nLinha 4");
  const rect=await prompt.evaluate(e=>({width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height,right:e.getBoundingClientRect().right}));
  assert.ok(rect.width>=100&&rect.height>short&&rect.right<=size.width,JSON.stringify({size,rect}));
  if(size.width>=1150)await page.screenshot({path:(process.argv[2]||"/tmp/noctan-ui-refinement")+"-"+size.width+".png"});
 }
 console.log(JSON.stringify({short,tall,limited,carousel,video:"play/pause verified",icon:"reload verified",layouts:[1920,1150,870]}));
 assert.deepEqual(errors,[]);
 console.log("Preview mock: screenshot e clique no lote conferidos; nenhuma chamada real de IA.");
}finally{await browser?.close();await new Promise(r=>server.close(r));}
