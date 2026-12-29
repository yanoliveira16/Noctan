import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Readable} from "node:stream";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {createProjectStore} from "../projects.mjs";
import {createProjectImporter, canImportFrom, readImportBody, MAX_IMPORT_BYTES} from "../project-import.mjs";
import {mountProjectImport} from "../public/project-import.js";
const manifest={schemaVersion:1,projects:[{name:"Jogo fictício",description:"Jogo",repo:"example/demo",context:"Dados de teste",instructions:"Usar testes",workspace:"/origem/outra-maquina",shareThreadContext:true},{name:"Outro",repo:""}]};
const fixture=async t=>{
  const dir=await mkdtemp(join(tmpdir(),"noctan-import-")); t.after(()=>rm(dir,{recursive:true,force:true}));
  const stats=[];const path=join(dir,"projects.json");
  const store=createProjectStore(path,{directory:async p=>{stats.push(p);return p===dir;}});
  let now=1000;const importer=createProjectImporter(store,{clock:()=>now,secret:Buffer.alloc(32,1)});
  return {dir,path,stats,store,importer,advance:n=>{now+=n;}};
};
const confirm=(row,overrides={})=>({project:row.project,token:row.token,confirm:true,workspace:"",shareThreadContext:false,...overrides});
test("preview: no write, no stat of origin, no sessions or hidden fields",async t=>{
  const f=await fixture(t);const result=await f.importer.preview(manifest);
  assert.equal(result.projects.length,2);assert.deepEqual(f.stats,[]);
  await assert.rejects(readFile(f.path),{code:"ENOENT"});
  const row=result.projects[0];assert.equal(row.project.workspace,"/origem/outra-maquina");
  assert.equal(row.project.instructions,"Usar testes");
  const p=await f.importer.confirm(confirm(row));
  assert.equal(p.workspace,"");assert.equal(p.shareThreadContext,false);assert.equal(p.archived,false);
  assert.equal(p.repo,"example/demo");assert.ok(p.id);assert.deepEqual(f.stats,[]);
  assert.equal((await f.store.list()).length,1);assert.equal((await f.store.list())[0].name,row.project.name);
});
test("only explicit valid local workspace connects",async t=>{
  const f=await fixture(t);const [a,b]=(await f.importer.preview(manifest)).projects;
  await assert.rejects(f.importer.confirm(confirm(a,{workspace:"/bad"})),{status:400});
  assert.deepEqual(f.stats,["/bad"]);
  await assert.rejects(f.importer.confirm(confirm(a,{workspace:"//host/share"})),{status:400});
  assert.deepEqual(f.stats,["/bad"]);
  const p=await f.importer.confirm(confirm(b,{workspace:f.dir,shareThreadContext:true}));
  assert.equal(p.workspace,f.dir);assert.equal(p.shareThreadContext,true);
});
test("token binds every reviewed field and expires",async t=>{
  const f=await fixture(t);const [row]=(await f.importer.preview(manifest)).projects;
  for(const key of ["name","description","repo","context","instructions","workspace"]){
    const project={...row.project,[key]:key==="repo"?"demo/altered":"changed"};
    await assert.rejects(f.importer.confirm(confirm(row,{project})),{status:409});
  }
  await assert.rejects(f.importer.confirm(confirm(row,{confirm:false})),{status:400});
  await assert.rejects(f.importer.confirm(confirm(row,{token:"invalid"})),{status:409});
  f.advance(600001);await assert.rejects(f.importer.confirm(confirm(row)),{status:409});
  assert.deepEqual(await f.store.list(),[]);
});
test("race and replay never overwrite, archive also deduped",async t=>{
  const f=await fixture(t);const [a]=(await f.importer.preview(manifest)).projects;
  const results=await Promise.allSettled([f.importer.confirm(confirm(a)),f.importer.confirm(confirm(a))]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(results.find(r=>r.status==="rejected").reason.status,409);
  const original=(await f.store.list())[0];await f.store.update(original.id,{archived:true});
  const row=(await f.importer.preview({schemaVersion:1,projects:[{name:" JOGO FICTÍCIO ",context:"new"}]})).projects[0];
  assert.equal(row.duplicate,true);await assert.rejects(f.importer.confirm(confirm(row)),{status:409});
  const after=(await f.store.list())[0];assert.equal(after.context,original.context);assert.equal(after.id,original.id);assert.equal(after.archived,true);
});
test("manual project appearing after preview is preserved",async t=>{
  const f=await fixture(t);const [a]=(await f.importer.preview(manifest)).projects;
  await f.store.create({name:a.project.name,context:"Manual"});await assert.rejects(f.importer.confirm(confirm(a)),{status:409});
  assert.equal((await f.store.list())[0].context,"Manual");
});
test("reject malformed, unsupported schema, credentials, extra fields, duplicate names",async t=>{
  const f=await fixture(t);
  const all=[{},[],{schemaVersion:2,projects:[{name:"a"}]}, {schemaVersion:1,projects:[]},{schemaVersion:1,projects:Array(31).fill({name:"a"})},
    {schemaVersion:1,projects:[{name:"N"},{name:"Ｎ"}]}, {schemaVersion:1,projects:[{name:"N",id:"reuse"}]},
    {schemaVersion:1,projects:[{name:"N",sessions:[]}]},{schemaVersion:1,projects:[JSON.parse('{"name":"N","__proto__":{"x":1}}')]},
    {schemaVersion:1,projects:[{name:"N",repo:"https://user:pass@host.test/owner/repo"}]},
    {schemaVersion:1,projects:[{name:"N",context:"password=EXAMPLE-SECRET"}]},{schemaVersion:1,projects:[{name:"N",context:"a".repeat(24001)}]},
    {schemaVersion:1,projects:[{name:"\nN"}]},{schemaVersion:1,projects:[{name:"N",workspace:null}]},{schemaVersion:1,projects:[{name:"N",shareThreadContext:"true"}]}];
  for(const item of all) await assert.rejects(f.importer.preview(item),{status:400});
  assert.deepEqual(await f.store.list(),[]);
});
test("local origin, host, application/json required; no tunnel calls",()=>{
  const valid={method:"POST",host:"localhost:8000",origin:"http://localhost:8000",contentType:"application/json; charset=utf-8"};
  assert.equal(canImportFrom(valid,8000),true);
  for(const override of [{origin:""},{origin:"http://evil.test"},{host:"evil.test"},{host:"127.0.0.1:8000"},{method:"GET"},{contentType:"text/plain"}])
    assert.equal(canImportFrom({...valid,...override},8000),false);
  assert.equal(canImportFrom({...valid,host:"127.0.0.1:8000",origin:"http://127.0.0.1:8000"},8000),true);
});
test("body size in bytes and UTF-8 validated; malformed archive rejected",async()=>{
  assert.deepEqual(await readImportBody(Readable.from([Buffer.from('{"a":1}') ])),{a:1});
  await assert.rejects(readImportBody(Readable.from([Buffer.alloc(MAX_IMPORT_BYTES+1)])),{status:413});
  await assert.rejects(readImportBody(Readable.from([Buffer.from([0xff,0xfe])])),{status:400});
  await assert.rejects(readImportBody(Readable.from([Buffer.from("PK\u0003\u0004")])),{status:400});
});
test("corrupt store fails closed, no overwrite",async t=>{
  const f=await fixture(t);await writeFile(f.path,"broken");await assert.rejects(f.importer.preview(manifest),{status:503});
  assert.equal(await readFile(f.path,"utf8"),"broken");
});
class El {
  constructor(tag){this.tagName=tag;this.children=[];this.style={};this.textContent="";this.disabled=false;this.checked=false;this.value="";}
  append(...children){this.children.push(...children);}
  replaceChildren(...children){this.children=children;}
  setAttribute(){}
  addEventListener(){}
  showModal(){this.open=true;}
  close(){this.open=false;}
  remove(){this.removed=true;}
}
const all=(node,pred)=>[...(pred(node)?[node]:[]),...node.children.flatMap(n=>all(n,pred))];
test("UI actual modal requires selective review and sends one confirmed project",async t=>{
  const f=await fixture(t);const doc={body:new El("body"),createElement:tag=>new El(tag)};
  const calls=[];let refreshed=0;
  const request=async(path,{body})=>{calls.push(path);return path.endsWith("preview")?f.importer.preview(JSON.parse(body)):f.importer.confirm(JSON.parse(body));};
  const dialog=mountProjectImport({doc,request,onImported:async()=>{refreshed++;}});
  assert.equal(dialog.open,true);
  const file=all(dialog,n=>n.type==="file")[0];
  file.files=[{size:123,name:"fake.json",text:async()=>JSON.stringify(manifest)}];await file.onchange();
  const submits=all(dialog,n=>n.tagName==="button"&&n.textContent==="Importar este projeto");
  assert.equal(submits.length,2);assert.ok(submits.every(n=>n.disabled));
  const boxes=all(dialog,n=>n.type==="checkbox");assert.equal(boxes.length,4);assert.equal(boxes[0].checked,false);
  boxes[1].checked=true;boxes[1].onchange();assert.equal(submits[0].disabled,false);
  await submits[0].onclick();assert.equal(submits[0].textContent,"Importado");assert.equal(refreshed,1);
  assert.deepEqual(calls,["/api/projects/import/preview","/api/projects/import/confirm"]);
  assert.equal((await f.store.list()).length,1);assert.equal(submits[1].disabled,true);
});
test("real server entry routes local preview and one-item confirmation; package serves modal",async t=>{
  const f=await fixture(t);
  const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
  const route=server.slice(server.indexOf('    if (path === "/api/projects/import/preview"'),server.indexOf('    const projectRoute = path.match('));
  assert.ok(route.includes("canImportFrom")); assert.ok(route.includes("projectImporter.confirm"));
  const handler=vm.runInNewContext("(async (req,res,path)=>{"+route+"})",{
    canImportFrom,readImportBody,projectImporter:f.importer,PORT:8000,config:{workspace:""},projectMetadata:p=>p,json:(_r,status,body)=>({status,body})
  });
  const req=(body,origin="http://localhost:8000")=>Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method:"POST",headers:{host:"localhost:8000",origin,"content-type":"application/json"}});
  let result=await handler(req(manifest,"https://external.test"),{},"/api/projects/import/preview");
  assert.equal(result.status,403);
  result=await handler(req(manifest),{},"/api/projects/import/preview");assert.equal(result.status,200);
  const row=result.body.projects[0];assert.equal((await f.store.list()).length,0);
  result=await handler(req(confirm(row)),{},"/api/projects/import/confirm");assert.equal(result.status,201);
  assert.equal((await f.store.list()).length,1);
  assert.match(server,/"\/project-import.js": "project-import.js"/);
  assert.match(server,/"\/projects.js": "projects.js"/);
  assert.match(server,/req\.method === "GET" &&\s*isPublicStaticFile\(path\)/);
  assert.match(readFileSync(new URL("../public/projects.js",import.meta.url),"utf8"),/mountProjectImport\(\{doc,request,onImported:refresh\}\)/);
  assert.ok(JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8")).build.files.includes("project-import.mjs"));
});
