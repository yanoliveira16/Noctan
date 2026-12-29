import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const server=readFileSync(new URL("../server.mjs",import.meta.url),"utf8").replace(/\r\n/g,"\n");
const desktop=readFileSync(new URL("../desktop.mjs",import.meta.url),"utf8").replace(/\r\n/g,"\n");
const appSource=readFileSync(new URL("../public/app.js",import.meta.url),"utf8");
function guardFixture(){
 const active=new Map(),approvals=new Map(),projectStarting=new Set(),projectLaunching=new Set();
 const source=server.slice(server.indexOf("let desktopUpdateReserved ="),server.indexOf("const BILLING_ERROR_PATTERN"));
 const result=new Function("active","approvals","projectStarting","projectLaunching",source.replace(/^export /gm,"")+
  "\nreturn {desktopUpdateBlockReason,reserveDesktopUpdate,releaseDesktopUpdate,enterDesktopMutation,leaveDesktopMutation,finishBoot:()=>desktopBootRecoveryPending=false};"
 )(active,approvals,projectStarting,projectLaunching);
 return {...result,active,approvals,projectStarting,projectLaunching};
}
function ipcFixture(guard){
 let isQuitting=false,updateInstallReserved=false,calls=0,fail=false;
 const events=[],work=[];
 const updateState={status:"downloaded",availableVersion:"1.0.85",currentVersion:"1.0.84"};
 const app={getVersion:()=>updateState.currentVersion};let handler;
 const ipcMain={handle:(name,fn)=>{assert.equal(name,"updater:install");handler=fn;}};
 const autoUpdater={quitAndInstall:(silent,run)=>{assert.equal(silent,true);assert.equal(run,true);calls++;if(fail)throw Error("installer failed");}};
 const currentUpdateStatus=()=>({...updateState,installBlockedReason:guard.desktopUpdateBlockReason()});
 const setUpdateState=patch=>{Object.assign(updateState,patch);events.push({...updateState});};
 const source=desktop.slice(desktop.indexOf('  ipcMain.handle("updater:install",'),desktop.indexOf("\n\n  if (!app.isPackaged)",desktop.indexOf('  ipcMain.handle("updater:install",')));
 const factory=new Function("ipcMain","updateState","app","serverForUpdates","autoUpdater","currentUpdateStatus","setUpdateState","setImmediate","isVersionStrictlyNewer",`
 let isQuitting=false,updateInstallReserved=false;
 ${desktop.slice(desktop.indexOf("function recoverFailedUpdateInstall()"),desktop.indexOf("// Squirrel.Mac"))}
 ${source}
 `);
 factory(ipcMain,updateState,app,guard,autoUpdater,currentUpdateStatus,setUpdateState,fn=>work.push(fn),(a,b)=>a==="1.0.85"&&b==="1.0.84");
 return {call:version=>handler({},version),events,work,updateState,fail:()=>fail=true,calls:()=>calls};
}
test("real backend reservation covers boot, live runs, approvals, starting/launching, and ingress before await",()=>{
 const g=guardFixture();
 assert.deepEqual(g.reserveDesktopUpdate(),{ok:false,reason:"busy"});g.finishBoot();
 for(const x of [g.active,g.approvals,g.projectStarting,g.projectLaunching]){
  if(x instanceof Map)x.set("id",{});else x.add("id");
  assert.deepEqual(g.reserveDesktopUpdate(),{ok:false,reason:"busy"});
  x.delete("id");
 }
 assert.equal(g.enterDesktopMutation(),true);
 assert.deepEqual(g.reserveDesktopUpdate(),{ok:false,reason:"busy"});
 g.leaveDesktopMutation();
 assert.deepEqual(g.reserveDesktopUpdate(),{ok:true});
 assert.deepEqual(g.reserveDesktopUpdate(),{ok:false,reason:"installing"});
 assert.equal(g.enterDesktopMutation(),false);
 g.releaseDesktopUpdate();assert.equal(g.enterDesktopMutation(),true);g.leaveDesktopMutation();
 assert.equal(g.desktopUpdateBlockReason(),null);
});
test("real install IPC rejects active, stale and second-window clicks; idle reserves before scheduled install",()=>{
 const g=guardFixture();g.finishBoot();const i=ipcFixture(g);
 g.active.set("coordinator",{});
 assert.equal(i.call("1.0.85").reason,"busy");assert.equal(i.work.length,0);
 g.active.clear();
 assert.equal(i.call("1.0.84").reason,"stale");
 assert.deepEqual(i.call("1.0.85"),{ok:true});
 assert.equal(g.desktopUpdateBlockReason(),"installing");
 assert.equal(g.enterDesktopMutation(),false,"new mobile/desktop request cannot race restart");
 assert.equal(i.call("1.0.85").reason,"installing");
 assert.equal(i.work.length,1);assert.equal(i.calls(),0);
 i.work.shift()();assert.equal(i.calls(),1);
 assert.equal(i.events.at(-1).status,"installing");
});
test("failed installer releases reservation, preserves downloaded state, and allows explicit retry",()=>{
 const g=guardFixture();g.finishBoot();const i=ipcFixture(g);i.fail();
 assert.deepEqual(i.call("1.0.85"),{ok:true});i.work.shift()();
 assert.equal(g.desktopUpdateBlockReason(),null);assert.equal(i.events.at(-1).status,"downloaded");assert.equal(i.events.at(-1).installError,true);
 assert.deepEqual(i.call("1.0.85"),{ok:true});
});
test("production HTTP ingress and IPC status polling are wired to guard with fail-closed semantics",()=>{
 assert.match(server,/const mutating = !\["GET","HEAD","OPTIONS"\]\.includes\(req\.method\);[\s\S]*?if \(mutating && !enterDesktopMutation\(\)\)[\s\S]*?json\(res, 409/);
 assert.match(server,/finally \{\s*if \(mutating\) leaveDesktopMutation\(\);\s*\}/);
 assert.match(server,/recoverInterruptedSessionsForThisBoot\(\)\.catch\(\(\) => \{\}\)\.finally\(\(\) => \{ desktopBootRecoveryPending = false; \}\)/);
 assert.match(desktop,/if \(updateInstallReserved\) \{ recoverFailedUpdateInstall\(\); return; \}/);
 assert.match(desktop,/serverForUpdates \? serverForUpdates\.desktopUpdateBlockReason\(\) : "verifying"/);
 assert.match(appSource,/setInterval\(async\(\)=>\{\s*if\(updaterPollBusy\|\|updaterLastStatus\?\.status!=="downloaded"\)return;[\s\S]*?noctanUpdater\.getStatus\(\)/);
 assert.match(appSource,/if\(status\.revision<updaterRevision\)return;/);
});
