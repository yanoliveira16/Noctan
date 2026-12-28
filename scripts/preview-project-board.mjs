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
 {id:"w1",title:"Revisar online",role:"worker",status:"waiting",queued:true,pendingPrompt:"Revisar a sincronização sem publicar servidor.",updatedAt:now},
 {id:"w2",title:"Otimização Ultra",role:"worker",status:"running",active:true,updatedAt:now},
 {id:"w3",title:"Testar construção",role:"worker",status:"idle",interrupted:true,updatedAt:now},
 {id:"w4",title:"Auditoria da campanha",role:"worker",status:"completed",runStatus:"completed",updatedAt:now}];
const sessions=threads.map(t=>({...t,projectId:"pg",projectRole:t.role,liveActive:t.active}));
const board={projectId:"pg",coordinatorId:"coord",threads,model,limit:{blocked:0,resetAt:null},pullRequests:[{number:"42",url:"https://github.com/exemplo/primal-gods/pull/42"}],artifacts:[{name:"relatorio-exemplo.pdf",url:"/api/attachments/relatorio-exemplo.pdf"}]};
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
$("conversationTitle").textContent="Coordenador · Primal Gods (MOCK)";
$("chat").replaceChildren();
for(const [role,text] of [["user","Separe o trabalho de hoje em tarefas independentes."],["assistant","Preparei as propostas no projeto. Você pode acompanhar todas no painel Threads e autorizar um lote para executá-las. As respostas de cada tarefa ficam disponíveis neste coordenador.\n\nEste é um exemplo visual com dados fictícios; nenhum agente foi iniciado."]]){
 const message=document.createElement("div");message.className="message "+role;const body=document.createElement("div");body.className="messageText";body.textContent=text;message.append(body);$("chat").append(message);
}
await view.refresh();view.render();
`;
const html=(await readFile(join(publicDir,"index.html"),"utf8")).replace('<script type="module" src="/app.js"></script>','<script type="module">'+mock+'</script>').replace('<script type="module" src="/connectors.js"></script>','');
const server=http.createServer(async(req,res)=>{if(req.url==="/"){res.writeHead(200,{"content-type":"text/html; charset=utf-8"});res.end(html);return;}
 if(!files.has(req.url)){res.writeHead(404).end();return;}
 res.writeHead(200,{"content-type":files.get(req.url)});res.end(await readFile(join(publicDir,req.url.slice(1))));});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
let browser;
try{
 browser=await chromium.launch({headless:true,...(process.env.NOCTAN_PREVIEW_CHROMIUM?{executablePath:process.env.NOCTAN_PREVIEW_CHROMIUM}:{}),args:["--no-sandbox","--disable-dev-shm-usage"]});
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 const errors=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto("http://127.0.0.1:"+server.address().port);
 await page.locator("#projectBoardContent .boardThread").first().waitFor();
 assert.match(await page.locator("#projectBoardContent").innerText(),/Aguardando você/);
 assert.match(await page.locator("#projectBoardContent").innerText(),/Em andamento/);
 await page.screenshot({path:process.argv[2]||"noctan-project-board.png"});
 await page.locator("#projectBoardLaunch").click();
 await page.waitForFunction(()=>window.__previewCalls.some(c=>c.url.endsWith("/dispatch")));
 const calls=await page.evaluate(()=>window.__previewCalls);
 assert.deepEqual(calls.find(c=>c.url.endsWith("/dispatch")).body.ids,["w1"]);
 assert.deepEqual(errors,[]);
 console.log("Preview mock: screenshot e clique no lote conferidos; nenhuma chamada real de IA.");
}finally{await browser?.close();await new Promise(r=>server.close(r));}
