import { execFile } from "node:child_process";
import { homedir } from "node:os";

const STATES = new Set(["OPEN", "MERGED", "CLOSED"]);
const UNKNOWN = Object.freeze({state:"UNKNOWN",isDraft:null,mergedAt:null,checkedAt:null});
const OWNER="[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?";
const REPO="[A-Za-z0-9_.-]{1,100}";
const REPO_PATTERN=new RegExp("^("+OWNER+")/("+REPO+")$");
const PR_PATTERN=new RegExp("^https://github\\.com/("+OWNER+")/("+REPO+")/pull/([1-9][0-9]{0,9})$","i");

export function linkedGithubRepo(value) {
  if(typeof value!=="string"||value.length>300)return null;
  // The project's explicitly linked repository is the authority, not a link
  // in its messages. Other hostnames, credentials, query/hash and paths fail.
  let input=value;
  if(input.startsWith("https://github.com/"))input=input.slice("https://github.com/".length);
  if(input.endsWith("/"))input=input.slice(0,-1);
  if(input.endsWith(".git"))input=input.slice(0,-4);
  const m=REPO_PATTERN.exec(input);
  return m&&m[0]===input&&m[2]!=="."&&m[2]!==".."?input.toLowerCase():null;
}
function citedPr(link,repo) {
  const m=typeof link?.url==="string"&&PR_PATTERN.exec(link.url);
  const n=m?Number(m[3]):NaN;
  if(!m||m[0]!==link.url||!Number.isSafeInteger(n)||n<=0||n>2147483647||String(link.number)!==m[3]||
     (m[1]+"/"+m[2]).toLowerCase()!==repo)return null;
  return {number:n,repo};
}
function responseState(raw,expected,checkedAt) {
  let v;
  try {v=typeof raw==="string"?JSON.parse(raw):raw;}catch{return {...UNKNOWN,checkedAt};}
  if(!v||typeof v!=="object"||v.number!==expected.number||!STATES.has(v.state)||
     typeof v.isDraft!=="boolean"||!citedPr({url:v.url,number:v.number},expected.repo))return {...UNKNOWN,checkedAt};
  if(v.state==="MERGED"){
    if(typeof v.mergedAt!=="string"||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v.mergedAt)||
       !Number.isFinite(Date.parse(v.mergedAt)))return {...UNKNOWN,checkedAt};
  }else if(v.mergedAt!==null)return {...UNKNOWN,checkedAt};
  // Do not copy title, body, repository name, CLI errors, raw JSON or tokens.
  return {state:v.state,isDraft:v.isDraft,mergedAt:v.state==="MERGED"?v.mergedAt:null,checkedAt};
}
export function ghReadOnlyEnv(base=process.env) {
  // Let gh use the account already configured in its user-level credential
  // store. Do not inspect/export tokens (including model provider keys).
  const out={};
  const allow=new Set(["PATH","PATHEXT","HOME","USERPROFILE","APPDATA","LOCALAPPDATA","SYSTEMROOT","WINDIR","TEMP","TMP","TMPDIR",
    "XDG_CONFIG_HOME","XDG_DATA_HOME","LANG","LC_ALL","SSL_CERT_FILE","SSL_CERT_DIR"]);
  for(const k of Object.keys(base))if(allow.has(k.toUpperCase())&&typeof base[k]==="string")out[k]=base[k];
  return {...out,GH_HOST:"github.com",GH_PROMPT_DISABLED:"1",GH_NO_UPDATE_NOTIFIER:"1",GH_NO_EXTENSION_UPDATE_NOTIFIER:"1",
    NO_COLOR:"1",GH_PAGER:""};
}
export function readGhPr(repo,number,{exec=execFile,timeoutMs=4000,env=process.env,cwd=homedir()}={}) {
  const normalized=linkedGithubRepo(repo);
  if(!normalized||normalized!==repo||!Number.isInteger(number)||number<1||number>2147483647)return Promise.reject(Error("unavailable"));
  return new Promise((resolve,reject)=>{
    // Fixed read-only command, no shell, fully qualified host and validated args.
    exec("gh",["pr","view",String(number),"--repo","github.com/"+normalized,"--json","number,state,mergedAt,isDraft,url"],
      {shell:false,windowsHide:true,cwd,timeout:timeoutMs,killSignal:"SIGKILL",maxBuffer:16384,env:ghReadOnlyEnv(env)},
      (error,stdout)=>error?reject(Error("unavailable")):resolve(stdout));
  });
}
function boundedRead(fn,ms) {
  let timer;
  return Promise.race([Promise.resolve().then(fn),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("unavailable")),ms);})])
    .finally(()=>clearTimeout(timer));
}

// In-memory only, per project/repo/PR cache. Board GET stays immediate/nonblocking:
// unknown until exact read succeeds. Two process slots globally, max 12 citations
// per board request, bounded queue/cache. No timer/poll without an existing board read.
export function createGithubPrStatus({read=readGhPr,now=Date.now,ttlMs=60000,errorTtlMs=120000,timeoutMs=4500,
  maxPerBoard=12,maxQueue=24,maxCache=256,concurrency=2}={}) {
  const cache=new Map(),pending=new Set(),queue=[];
  let running=0, waiters=[];
  const keyFor=(project,pr)=>JSON.stringify([project.id,pr.repo,pr.number]);
  const prune=()=>{while(cache.size>maxCache)cache.delete(cache.keys().next().value);};
  function drain(){
    while(running<concurrency&&queue.length){
      const {key,pr}=queue.shift();running++;
      void boundedRead(()=>read(pr.repo,pr.number),timeoutMs).then(raw=>{
        const at=now(),checkedAt=new Date(at).toISOString(),value=responseState(raw,pr,checkedAt);
        cache.delete(key);cache.set(key,{value,until:at+(value.state==="UNKNOWN"?errorTtlMs:ttlMs)});prune();
      },()=>{
        const at=now();cache.delete(key);cache.set(key,{value:{...UNKNOWN,checkedAt:new Date(at).toISOString()},until:at+errorTtlMs});prune();
      }).finally(()=>{
        pending.delete(key);running--;drain();
        if(!running&&!queue.length){for(const done of waiters)done();waiters=[];}
      });
    }
  }
  function view(project,board) {
    const repo=linkedGithubRepo(project?.repo);
    const links=Array.isArray(board?.pullRequests)?board.pullRequests:[];
    if(!repo||project?.archived||typeof project?.id!=="string"||!project.id)return {...board,pullRequests:links.map(link=>({...link,...UNKNOWN}))};
    const knownThreads=new Map((Array.isArray(board.threads)?board.threads:[]).map(t=>[t.id,String(t.updatedAt||"")]));
    const eligible=links.map(link=>({link,pr:citedPr(link,repo)}))
      .filter(x=>x.pr&&knownThreads.has(x.link.sessionId))
      .sort((a,b)=>knownThreads.get(b.link.sessionId).localeCompare(knownThreads.get(a.link.sessionId)));
    const budget=new Set();
    for(const {pr} of eligible){
      const key=keyFor(project,pr);
      if(budget.has(key))continue;
      // Existing fresh results do not consume the refresh budget. On large boards,
      // subsequent calls can fill another bounded slice without starving old PRs.
      const entry=cache.get(key);
      if(entry?.until>now()||pending.has(key))continue;
      if(budget.size>=maxPerBoard||pending.size>=maxQueue)break;
      budget.add(key);pending.add(key);queue.push({key,pr});
    }
    drain();
    return {...board,pullRequests:links.map(link=>{
      const pr=citedPr(link,repo), entry=pr&&knownThreads.has(link.sessionId)?cache.get(keyFor(project,pr)):null;
      return {...link,...(entry?.until>now()?entry.value:UNKNOWN)};
    })};
  }
  return {view,settled:()=>running||queue.length?new Promise(resolve=>waiters.push(resolve)):Promise.resolve()};
}
