import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mountProfileName, createUpdateNotice, newerVersion } from "../public/account-menu.js";
function fixture(){
  const nodes=new Map(),data=new Map();
  const doc={getElementById:id=>{if(!nodes.has(id))nodes.set(id,{textContent:id==="profileDisplayName"?"Yan":"",hidden:true,disabled:false,value:"",addEventListener(){}});return nodes.get(id)}};
  return {doc,$:doc.getElementById,storage:{getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)},data};
}
const current="1.0.82",ready={status:"downloaded",currentVersion:current,availableVersion:"1.0.83"};
test("local profile name persists without altering provider account or showing invented plan",()=>{
 const f=fixture();mountProfileName(f);
 assert.equal(f.$("profileDisplayName").textContent,"Yan");assert.equal(f.$("profileAvatar").textContent,"Y");
 f.$("profileNameField").value="  Meu perfil  ";f.$("profileNameSave").onclick();
 assert.equal(f.$("profileDisplayName").textContent,"Meu perfil");
 mountProfileName(f);assert.equal(f.$("profileNameField").value,"Meu perfil");
 assert.deepEqual([...f.data.keys()],["noctan.localProfileName"]);
});
test("actual popup only for confirmed newer version, deferral persists through download and reload",()=>{
 const f=fixture();const updater={getStatus:async()=>ready,installNow:()=>assert.fail("no implicit installation")};
 let view=createUpdateNotice({...f,updater}); const panel=f.$("updateNotice");
 view.render({status:"downloaded",currentVersion:current,availableVersion:current}); assert.equal(panel.hidden,true);
 view.render({...ready,status:"available"}); assert.equal(panel.hidden,false);assert.equal(f.$("updateNoticeInstall").disabled,true);
 f.$("updateNoticeLater").onclick(); assert.equal(panel.hidden,true);
 view.render(ready);assert.equal(panel.hidden,true);
 view=createUpdateNotice({...f,updater});view.render(ready);assert.equal(panel.hidden,true);
 view.render({...ready,status:"downloading",percent:73},{force:true});assert.equal(panel.hidden,false);
 view.render(ready);assert.equal(panel.hidden,false);assert.equal(f.$("updateNoticeInstall").disabled,false);
 f.$("updateNoticeLater").onclick();view.render({...ready,availableVersion:"1.0.84"});assert.equal(panel.hidden,false);
 view.deferFromOtherWindow("1.0.84");assert.equal(panel.hidden,true);
 assert.equal(newerVersion("1.0.82-local.3","1.0.82"),false);assert.equal(newerVersion("not-a-version",current),false);
});
test("update action blocks active runs, stale version, failure; explicit current version installs once",async()=>{
 const f=fixture();let permitted=false,calls=0,latest=ready;
 const view=createUpdateNotice({...f,canInstall:async()=>permitted,updater:{getStatus:async()=>latest,installNow:async()=>{calls++;return {ok:true}}}});
 view.render(ready);await f.$("updateNoticeInstall").onclick();assert.equal(calls,0);assert.match(f.$("updateNoticeStatus").textContent,/tarefas em execução/);
 permitted=true;latest={...ready,availableVersion:"1.0.84"};
 await f.$("updateNoticeInstall").onclick();assert.equal(calls,0);assert.equal(f.$("updateNoticeVersion").textContent,"Versão 1.0.84");
 await f.$("updateNoticeInstall").onclick();await f.$("updateNoticeInstall").onclick();assert.equal(calls,1);assert.equal(f.$("updateNoticeInstall").disabled,true);
});
test("navigation preserves original control IDs inside profile popover and no unauthenticated plan",()=>{
 const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
 const nav=html.slice(html.indexOf('<nav class="sideNav'),html.indexOf("</nav>"));
 const profile=html.slice(html.indexOf('id="profilePopover"'),html.indexOf('</details>',html.indexOf('id="profilePopover"')));
 for(const id of ["new","shellSearchBtn","projectBtn","projectLibraryBtn"])assert.match(nav,new RegExp('id="'+id+'"'));
 for(const id of ["settingsBtn","updateBtn","connectBtn","connectorsBtn","sidebarCredits","discoverBtn","connection","workspaceLabel","appVersion"]){
   assert.doesNotMatch(nav,new RegExp('id="'+id+'"'));assert.match(profile,new RegExp('id="'+id+'"'));
 }
 assert.match(html,/class="pcControllerFooter"><button id="pcControllerBtn"/);
 assert.doesNotMatch(profile,/id="pcControllerBtn"/);
 assert.match(profile,/Ver na Anthropic/);assert.doesNotMatch(profile,/Plano Pro|5 horas|US\$ 200/);
 const css=readFileSync(new URL("../public/style.css",import.meta.url),"utf8");assert.match(css,/profileMenu.*profilePopover/);
});

test("chat and side panels retain native accessible scrolling with a discreet 6px scrollbar",()=>{
 const html=readFileSync(new URL("../public/index.html",import.meta.url),"utf8");
 const css=readFileSync(new URL("../public/style.css",import.meta.url),"utf8");
 for(const id of ["chat","sessions","projectBoardContent"])assert.match(html,new RegExp('id="'+id+'"[^>]*tabindex="0"[^>]*aria-label='));
 const rules=css.slice(css.indexOf("/* Thin native scrollbars"),css.indexOf("/* Profile must open upward"));
 assert.match(rules,/\.chat,\.sessions,\.boardContent/);
 assert.match(rules,/::-webkit-scrollbar\{width:6px;height:6px\}/);
 assert.match(rules,/::-webkit-scrollbar-track\{background:transparent\}/);
 assert.match(rules,/::-webkit-scrollbar-thumb:hover/);
 assert.match(rules,/:focus-visible/);
 assert.match(rules,/forced-colors:active/);
 assert.doesNotMatch(rules,/overflow:\s*hidden|scrollbar-width:\s*none|display:\s*none/);
});

test("downloaded update shows blocked reason without a click, re-enables after idle, and never auto-installs",async()=>{
 const a=fixture(),b=fixture();let calls=0,latest={...ready,installBlockedReason:"busy"};
 const updater={getStatus:async()=>latest,installNow:async version=>{assert.equal(version,ready.availableVersion);calls++;return {ok:true}}};
 const first=createUpdateNotice({...a,updater}),second=createUpdateNotice({...b,updater});
 first.render(latest);second.render(latest);
 for(const f of [a,b]){
  assert.equal(f.$("updateNoticeInstall").disabled,true);
  assert.match(f.$("updateNoticeStatus").textContent,/tarefas em execução/);
  assert.equal(f.$("updateNoticeStatus").className,"updateNoticeBlocked");
  await f.$("updateNoticeInstall").onclick();
 }
 assert.equal(calls,0);
 latest={...ready,installBlockedReason:null};
 first.render(latest);second.render(latest);
 assert.equal(a.$("updateNoticeInstall").disabled,false);assert.equal(b.$("updateNoticeInstall").disabled,false);
 assert.equal(calls,0);
 await a.$("updateNoticeInstall").onclick();
 assert.equal(calls,1);
 second.render({...latest,status:"installing"});
 assert.equal(b.$("updateNoticeInstall").disabled,true);
 assert.match(b.$("updateNoticeStatus").textContent,/Reiniciando/);
 await b.$("updateNoticeInstall").onclick();assert.equal(calls,1);
});

test("main-side rejection after the renderer check displays the reason, retry remains explicit",async()=>{
 const f=fixture();let calls=0;const busy={...ready,installBlockedReason:"busy"};
 const view=createUpdateNotice({...f,updater:{getStatus:async()=>ready,installNow:async()=>{calls++;return {ok:false,reason:"busy",status:busy};}}});
 view.render(ready);await f.$("updateNoticeInstall").onclick();
 assert.equal(calls,1);assert.equal(f.$("updateNoticeInstall").disabled,true);
 assert.match(f.$("updateNoticeStatus").textContent,/tarefas em execução/);
 view.render({...ready,installBlockedReason:null});assert.equal(f.$("updateNoticeInstall").disabled,false);
 assert.equal(calls,1);
});
