import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createModelCatalog, selectChatModels } from "../openai-model-catalog.mjs";
const data = (...ids) => ids.map(id => ({id}));
const ok = (rows, more = false, lastId) => ({ok: true, json: async () => ({data: rows, has_more: more, last_id: lastId})});

test("filters non-chat endpoints and shutdown models; keeps current/future text model IDs", () => {
  const rows = [...data("gpt-5.4", "gpt-5.2", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.12-nova", "gpt-5.4", "gpt-6-realtime", "gpt-5-audio", "gpt-5-transcribe", "gpt-image-2", "text-embedding-3-small", "o3-deep-research", "gpt-4o", "o4-mini", "<script>", "gpt-5-chat-latest"), {id:"gpt-5.1", shutdown_date:"2026-01-01"}];
  assert.deepEqual(selectChatModels(rows, Date.parse("2026-12-27")), ["o4-mini", "gpt-6.12-nova", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-5.4", "gpt-5.2"]);
});
test("pagination uses only fixed models URL; cache, force, expiry and key changes", async () => {
  let now=0;
  const calls=[];
  const catalog=createModelCatalog({now:()=>now,fetchImpl:async (url, options)=>{
    calls.push([url.toString(),options.headers.Authorization,options.redirect]);
    assert.equal(url.origin,"https://api.openai.com");
    assert.equal(url.pathname,"/v1/models");
    assert.equal(url.searchParams.get("limit"),"100");
    if (url.searchParams.get("after")==="last") return ok(data("gpt-6.2-sol","gpt-6.3-astra"));
    return ok(data(options.headers.Authorization==="Bearer fake-B"?"gpt-5.2":"gpt-6.3-astra"),options.headers.Authorization!=="Bearer fake-B","last");
  }});
  assert.deepEqual((await catalog.list("fake-A")).models,["gpt-6.3-astra","gpt-6.2-sol"]);
  assert.equal(calls.length,2);
  assert.equal((await catalog.list("fake-A")).source,"cache");
  assert.equal(calls.length,2);
  await catalog.list("fake-A",{force:true}); assert.equal(calls.length,4);
  now=300001; await catalog.list("fake-A"); assert.equal(calls.length,6);
  assert.deepEqual((await catalog.list("fake-B")).models,["gpt-5.2"]);
  assert.ok(calls.every(c=>c[2]==="error"));
  assert.deepEqual(await catalog.list(""),{models:[],source:"unavailable",status:"no-key"});
});
test("network failure falls back only to same key; auth denial drops prior list", async () => {
  let mode="ok";
  const catalog=createModelCatalog({fetchImpl:async ()=>{
    if(mode==="throw") throw Error("key must never leak");
    if(mode==="deny") return {ok:false,status:403};
    return ok(data("gpt-6.3-astra"));
  }});
  await catalog.list("A"); mode="throw";
  const stale=await catalog.list("A",{force:true});
  assert.equal(stale.source,"stale"); assert.deepEqual(stale.models,["gpt-6.3-astra"]);
  assert.deepEqual((await catalog.list("B")).models,[]);
  mode="ok"; await catalog.list("B"); mode="deny";
  assert.deepEqual(await catalog.list("B",{force:true}),{models:[],source:"unavailable",status:"access-denied"});
  mode="throw"; assert.deepEqual((await catalog.list("B")).models,[]);
});
test("inflight request is deduplicated and invalidated when key changes", async()=>{
  let resolveOld, count=0;
  const catalog=createModelCatalog({fetchImpl:async (_url,opt)=>{
    count++;
    if(opt.headers.Authorization==="Bearer A") return new Promise(r=>resolveOld=r);
    return ok(data("gpt-5.2"));
  }});
  const a=catalog.list("A"), duplicate=catalog.list("A");
  assert.equal(count,1);
  const b=await catalog.list("B");
  resolveOld(ok(data("gpt-6.3-astra")));
  assert.deepEqual(b.models,["gpt-5.2"]);
  assert.equal((await a).status,"key-changed");
  assert.equal((await duplicate).status,"key-changed");
  assert.deepEqual((await catalog.list("B")).models,["gpt-5.2"]);
});
test("malformed pagination never presents a partial list as live", async()=>{
  const catalog=createModelCatalog({fetchImpl:async()=>ok(data("gpt-6.3-astra"),true,"")});
  assert.deepEqual(await catalog.list("A"),{models:[],source:"unavailable",status:"network-error"});
});
test("desktop picker renders exact discovered IDs and preserves current, then saves exact ID", async()=>{
  const app=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
  const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
  const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8");
  const pkg=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8"));
  assert.match(server,/path === "\/api\/openai\/models"/);
  assert.match(server,/openaiCatalog\.list\(key/);
  assert.ok(pkg.build.files.includes("openai-model-catalog.mjs"));
  assert.doesNotMatch(html,/data-provider="openai" data-model=/);
  function el(){return {children:[],dataset:{},classList:{toggle(){}},replaceChildren(){this.children=[]},append(...nodes){this.children.push(...nodes)}}}
  let elements={};const $=id=>elements[id]||=el();
  const requests=[];
  const state={config:{openaiModel:"my-custom-id"},provider:"openai",current:null,running:false};
  const ctx={state,$,document:{createElement:el},modelLabel:id=>id,providerModel:()=>state.config.openaiModel,request:async(url,opts)=>{requests.push([url,opts]);return url.startsWith("/api/openai/models")?{models:["gpt-6.3-astra","gpt-5.2"],status:"ok"}:{}},message(){},keepProgressLast(){},show(){},refresh:async()=>{}};
  vm.createContext(ctx);
  vm.runInContext(app.slice(app.indexOf("let openaiModelRequest"),app.indexOf("function updateProviderUI"))+"\n"+app.slice(app.indexOf("async function selectProviderModel"),app.indexOf('document.querySelectorAll("[data-effort]").forEach')),ctx);
  await ctx.loadOpenaiModels();
  const buttons=$("openaiModels").children;
  assert.deepEqual(buttons.map(b=>b.dataset.model),["my-custom-id","gpt-6.3-astra","gpt-5.2"]);
  assert.match(buttons[0].children[0].textContent,/atual/);
  await ctx.selectProviderModel("gpt-6.3-astra","openai");
  assert.equal(JSON.parse(requests.at(-1)[1].body).openaiModel,"gpt-6.3-astra");
  assert.equal(requests[0][0],"/api/openai/models");
});
