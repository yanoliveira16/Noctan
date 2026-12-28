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
const files=new Map([["/projects.js","text/javascript"],["/style.css","text/css"],["/noctan-mark.png","image/png"]]);
const mock=String.raw`
import {createProjectsView} from "/projects.js";
const project={id:"pg",name:"Primal Gods · EXEMPLO",workspace:"D:/PrimalGods",effectiveWorkspace:"D:/PrimalGods",workspaceConnected:true,repo:"exemplo/primal-gods",shareThreadContext:true,instructions:"Preservar visuais, revisar antes de juntar.",context:"Ultrapassar 60 FPS no Ultra. Projeto local — somente dados fictícios."};
const model={provider:"openai",model:"modelo-de-teste",effort:"low"};
const now="2026-12-28T00:00:00Z";
const threads=[
 {id:"coord",title:"Coordenador",role:"coordinator",status:"idle",updatedAt:now},
 {id:"w1",title:"Revisar sincronização em rede",role:"worker",status:"waiting",queued:true,pendingPrompt:"Revisar a sincronização sem publicar servidor.",updatedAt:now},
 {id:"w2",title:"Corrigir construção do celeiro",role:"worker",status:"waiting",active:true,updatedAt:now},
 {id:"w3",title:"Otimização Ultra",role:"worker",status:"running",active:true,updatedAt:now},
 {id:"w4",title:"Revisar campanha dupla",role:"worker",status:"running",active:true,updatedAt:now},
 {id:"w5",title:"Conferir mapas depois da captura",role:"worker",status:"idle",interrupted:true,updatedAt:now},
 {id:"w6",title:"Auditoria da campanha",role:"worker",status:"completed",runStatus:"completed",updatedAt:now},
 {id:"w7",title:"Conferir menu de partida",role:"worker",status:"completed",runStatus:"completed",updatedAt:now}];
const sessions=threads.map(t=>({...t,projectId:"pg",projectRole:t.role,liveActive:t.active}));
const board={projectId:"pg",coordinatorId:"coord",threads,model,limit:{blocked:0,resetAt:null},pullRequests:[
 {number:"42",url:"https://github.com/exemplo/primal-gods/pull/42",sessionId:"w2"},
 {number:"43",url:"https://github.com/exemplo/primal-gods/pull/43",sessionId:"w3"},
 {number:"44",url:"https://github.com/exemplo/primal-gods/pull/44",sessionId:"w6"}],artifacts:[
 {name:"visao-exemplo.png",url:"/api/attachments/visao-exemplo.png",sessionId:"w2"},
 {name:"relatorio-exemplo.pdf",url:"/api/attachments/relatorio-exemplo.pdf",sessionId:"w3"},
 {name:"analise-exemplo.png",url:"/api/attachments/analise-exemplo.png",sessionId:"w6"}]};
const calls=[];window.__previewCalls=calls;
let current="coord";
const request=async(url,options={})=>{const body=options.body?JSON.parse(options.body):null;calls.push({url,body});
 if(url==="/api/projects")return [project];
 if(url.endsWith("/board"))return board;
 if(url.endsWith("/coordinator"))return {projectId:"pg",sessionId:"coord"};
 if(url.endsWith("/dispatch"))return {accepted:body.ids,projectId:"pg",model};
 if(url.endsWith("/pg"))return project;
 throw Error("Rota fora do mock");
};
const view=createProjectsView({request,sessions:()=>sessions,currentSession:()=>current,currentProjectId:()=>"pg",globalWorkspace:()=>"",
 openSession:id=>{current=id;view.render();},startSession(){},deleteSession(){},assigned(){},isBusy:()=>false,confirmAction:()=>true});
const $=id=>document.getElementById(id);
$("conversationTitle").textContent="Primal Gods · EXEMPLO";
$("workspaceLabel").textContent="D:/PrimalGods · ambiente fictício";
$("chat").replaceChildren();
for(const [role,text] of [["user","Separe o trabalho de hoje em tarefas independentes."],["assistant","Preparei as tarefas e organizei o projeto. O trabalho está dividido em três partes:\n\n• Aguardando você: revisar rede e conferir a construção.\n• Em andamento: otimização Ultra e campanha dupla.\n• Concluídas: auditoria e revisão do menu.\n\nVocê pode acompanhar cada thread, abrir os PRs e conferir os artefatos no painel à direita. A proposta de rede espera autorização no botão Disparar lote."],["user","Mantenha as tarefas separadas e preserve a qualidade."],["assistant","Certo. As instruções e a pasta do projeto ficam em Contexto.\n\nEste é um exemplo visual com dados inteiramente fictícios; nenhum agente foi iniciado."]]){
 const message=document.createElement("div");message.className="message "+role;const body=document.createElement("div");body.className="messageText";body.textContent=text;message.append(body);$("chat").append(message);
}
await view.refresh();view.render();
`;
const html=(await readFile(join(publicDir,"index.html"),"utf8")).replace('<script type="module" src="/app.js"></script>','<script type="module">'+mock+'</script>').replace('<script type="module" src="/connectors.js"></script>','');
const server=http.createServer(async(req,res)=>{if(req.url==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8"});res.end(html);return;}
 if(["/api/attachments/visao-exemplo.png","/api/attachments/analise-exemplo.png"].includes(req.url)){res.writeHead(200,{"content-type":"image/svg+xml"});res.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140"><rect width="240" height="140" fill="#191b20"/><rect x="7" y="7" width="226" height="22" rx="3" fill="#303542"/><rect x="7" y="38" width="73" height="82" rx="3" fill="#373c43"/><rect x="87" y="38" width="146" height="82" rx="3" fill="#252d32"/><path d="M92 100 112 90 133 96 153 65 174 72 196 48 226 57" stroke="#d6a93b" stroke-width="2" fill="none"/><text x="14" y="22" fill="#ddd" font-size="10">MOCK · EXEMPLO</text></svg>');return;}
 if(!files.has(req.url)){res.writeHead(404).end();return;}
 res.writeHead(200,{"content-type":files.get(req.url)});res.end(await readFile(join(publicDir,req.url.slice(1))));});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.NOCTAN_PREVIEW_CHROMIUM?{executablePath:process.env.NOCTAN_PREVIEW_CHROMIUM}:{}),args:["--no-sandbox","--disable-dev-shm-usage"]});
 const page=await browser.newPage({viewport:{width:1536,height:1340}});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto("http://127.0.0.1:"+server.address().port);
 await page.locator("#projectBoardContent .boardThread").first().waitFor();
 assert.match(await page.locator("#projectBoardContent").innerText(),/Aguardando você/);
 assert.match(await page.locator("#projectBoardContent").innerText(),/Em andamento/);
 const initial=await page.evaluate(()=>({board:document.getElementById("projectBoard").getBoundingClientRect().width,main:document.querySelector("main").getBoundingClientRect().width,nav:getComputedStyle(document.querySelector(".sidebar")).display}));
 assert.ok(initial.board/initial.main>.37&&initial.board/initial.main<.43);assert.equal(initial.nav,"none");
 assert.equal(await page.locator("#projectBoardThreadCount").innerText(),"8");
 assert.equal(await page.locator("#projectBoardLimit").isVisible(),false);
 await page.screenshot({path:process.argv[2]||"noctan-project-board.png"});
 await page.locator("#projectBoardNavToggle").click();assert.equal(await page.locator(".sidebar").isVisible(),true);await page.locator("#projectBoardNavToggle").click();
 await page.locator("#projectBoardExpand").click();assert.ok(await page.locator("main").evaluate(e=>e.classList.contains("projectBoardWide")));await page.locator("#projectBoardExpand").click();
 const waiting=page.locator(".boardGroupHead").filter({hasText:"Aguardando você"});await waiting.click();assert.equal(await waiting.getAttribute("aria-expanded"),"false");await waiting.click();
 await page.locator("#projectBoardContextTab").click();assert.match(await page.locator("#projectBoardContent").innerText(),/PASTA PRÓPRIA/);await page.locator("#projectBoardThreadsTab").click();
 await page.locator("#projectBoardLaunch").click();
 await page.waitForFunction(()=>window.__previewCalls.some(c=>c.url.endsWith("/dispatch")));
 const calls=await page.evaluate(()=>window.__previewCalls);
 assert.deepEqual(calls.find(c=>c.url.endsWith("/dispatch")).body.ids,["w1"]);
 assert.deepEqual(errors,[]);
 console.log("Preview mock: screenshot e clique no lote conferidos; nenhuma chamada real de IA.");
}finally{await browser?.close();await new Promise(r=>server.close(r));}
