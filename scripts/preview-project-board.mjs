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
const files=new Map([["/projects.js","text/javascript"],["/project-import.js","text/javascript"],["/style.css","text/css"],["/noctan-mark.png","image/png"]]);
const mock=String.raw`
import {createProjectsView} from "/projects.js";
const project={id:"pg",name:"Primal Gods · EXEMPLO",workspace:"D:/PrimalGods",effectiveWorkspace:"D:/PrimalGods",workspaceConnected:true,repo:"exemplo/primal-gods",shareThreadContext:true,instructions:"Preservar visuais, revisar antes de juntar.",context:"Ultrapassar 60 FPS no Ultra. Projeto local — somente dados fictícios."};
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
 {name:"relatorio-exemplo.pdf",url:"/api/attachments/relatorio-exemplo.pdf",sessionId:"w5"}]};
const normalMode=new URL(location.href).searchParams.get("normal")==="1";
const calls=[];window.__previewCalls=calls;
let current=normalMode?"normal":"project-coordinator-pg";
const request=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;calls.push({url,body});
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
`;
const html=(await readFile(join(publicDir,"index.html"),"utf8")).replace('<script type="module" src="/app.js"></script>','<script type="module">'+mock+'</script>').replace('<script type="module" src="/connectors.js"></script>','');
const server=http.createServer(async(req,res)=>{if(req.url==="/"||req.url==="/?normal=1"){res.writeHead(200,{"content-type":"text/html; charset=utf-8"});res.end(html);return;}
 if(["/api/attachments/visao-exemplo.png","/api/attachments/analise-exemplo.png"].includes(req.url)){res.writeHead(200,{"content-type":"image/svg+xml"});res.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140"><rect width="240" height="140" fill="#191b20"/><rect x="7" y="7" width="226" height="22" rx="3" fill="#303542"/><rect x="7" y="38" width="73" height="82" rx="3" fill="#373c43"/><rect x="87" y="38" width="146" height="82" rx="3" fill="#252d32"/><path d="M92 100 112 90 133 96 153 65 174 72 196 48 226 57" stroke="#d6a93b" stroke-width="2" fill="none"/><text x="14" y="22" fill="#ddd" font-size="10">MOCK · EXEMPLO</text></svg>');return;}
 if(!files.has(req.url)){res.writeHead(404).end();return;}
 res.writeHead(200,{"content-type":files.get(req.url)});res.end(await readFile(join(publicDir,req.url.slice(1))));});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.NOCTAN_PREVIEW_CHROMIUM?{executablePath:process.env.NOCTAN_PREVIEW_CHROMIUM}:{}),args:["--no-sandbox","--disable-dev-shm-usage"]});
 const page=await browser.newPage({viewport:{width:1920,height:1380}});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 const normal=process.argv[3]==="normal";
 await page.goto("http://127.0.0.1:"+server.address().port+(normal?"/?normal=1":""));
 if(normal){
   await page.locator(".message.assistant").first().waitFor();
   assert.equal(await page.locator("#projectBoard").isVisible(),false);assert.equal(await page.locator(".sidebar").isVisible(),true);
   const normalSize=await page.locator(".promptShell").evaluate(e=>({shell:e.getBoundingClientRect().width,prompt:e.querySelector("textarea").getBoundingClientRect().width}));
   assert.ok(normalSize.shell>650&&normalSize.prompt>350,"normal composer unexpectedly collapsed");
   await page.screenshot({path:process.argv[2]||"noctan-normal-chat.png"});
   await page.evaluate(()=>window.__previewProjectView.openDirectory());
   await page.getByRole("button",{name:"Importar projetos",exact:true}).click();
   assert.equal(await page.locator("dialog.projectImportDialog[open] #projectImportFile").count(),1);
   await page.getByRole("button",{name:"Fechar",exact:true}).click();
 }else{
   await page.locator("#projectBoardContent .boardThread").first().waitFor();
   assert.match(await page.locator("#projectBoardContent").innerText(),/Aguardando você/);
   assert.match(await page.locator("#projectBoardContent").innerText(),/Trabalhando/);
   const initial=await page.evaluate(()=>({board:document.getElementById("projectBoard").getBoundingClientRect().width,main:document.querySelector("main").getBoundingClientRect().width,nav:document.querySelector(".sidebar").getBoundingClientRect().width,total:document.querySelector(".layout").getBoundingClientRect().width}));
   assert.ok(initial.nav/initial.total>.18&&initial.nav/initial.total<.22);
   assert.ok(initial.board/initial.total>.30&&initial.board/initial.total<.34);
   assert.equal(await page.locator("#projectBoardThreadCount").innerText(),"7");
   assert.equal(await page.locator("#projectBoardLimit").isVisible(),false);
   assert.equal(await page.locator(".boardPrLink.merged").count(),2);
   assert.equal(await page.locator(".boardStatus.running.live").count(),3);
   const projectSize=await page.locator(".promptShell").evaluate(e=>({shell:e.getBoundingClientRect().width,prompt:e.querySelector("textarea").getBoundingClientRect().width}));
   assert.ok(projectSize.shell>650&&projectSize.prompt>350,"project composer unexpectedly collapsed");
   assert.ok(await page.locator("#new").evaluate(e=>e.querySelector("span").getBoundingClientRect().left-e.querySelector("svg").getBoundingClientRect().right<40));
   assert.equal(await page.locator("#projectBoardFilter svg").evaluate(e=>getComputedStyle(e).stroke!=="none"),true);
   await page.screenshot({path:process.argv[2]||"noctan-project-board.png"});
   await page.locator("#shellSidebarClose").click();assert.equal(await page.locator(".sidebar").isVisible(),false);await page.locator("#projectBoardNavToggle").click();assert.equal(await page.locator(".sidebar").isVisible(),true);
   await page.locator("#projectBoardExpand").click();assert.ok(await page.locator("main").evaluate(e=>e.classList.contains("projectBoardWide")));await page.locator("#projectBoardExpand").click();
   const waiting=page.locator(".boardGroupHead").filter({hasText:"Aguardando você"});await waiting.click();assert.equal(await waiting.getAttribute("aria-expanded"),"false");await waiting.click();
   const resolved=page.locator(".boardGroupHead").filter({hasText:"Resolvidos"});assert.equal(await resolved.getAttribute("aria-expanded"),"false");await resolved.click();assert.equal(await resolved.getAttribute("aria-expanded"),"true");await resolved.click();
   await page.locator("#projectBoardContextTab").click();assert.match(await page.locator("#projectBoardContent").innerText(),/PASTA PRÓPRIA/);await page.locator("#projectBoardThreadsTab").click();
   await page.locator("#projectLibraryBtn").click();assert.match(await page.locator("#projectBoardContent").innerText(),/Sua biblioteca/);await page.locator("#projectBoardThreadsTab").click();
   await page.locator("#projectBoardLaunch").click();
   await page.waitForFunction(()=>window.__previewCalls.some(c=>c.url.endsWith("/dispatch")));
   const calls=await page.evaluate(()=>window.__previewCalls);
   assert.deepEqual(calls.find(c=>c.url.endsWith("/dispatch")).body.ids,["w1"]);
 }
 assert.deepEqual(errors,[]);
 console.log("Preview mock: screenshot e clique no lote conferidos; nenhuma chamada real de IA.");
}finally{await browser?.close();await new Promise(r=>server.close(r));}
