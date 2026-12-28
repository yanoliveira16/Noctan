import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as access from "../mobile-project-access.mjs";
const source=readFileSync(new URL("../mobile-gateway.mjs",import.meta.url),"utf8").replace(/\r\n/g,"\n");
// Run the actual request handler and real allowlist with test-only data. No
// server listen, network request, DPAPI or real pairing credential is touched.
const fixture="fixture-only-token-not-real-0123456789";
function handler(){
 const begin=source.indexOf("const allowed ="),end=source.indexOf("server.on(",begin);
 assert(begin>=0&&end>begin);
 const stubs={URL,PORT:4178,DESKTOP_PORT:4177,token:fixture,http:{createServer:fn=>fn},...access};
 return new Function(...Object.keys(stubs),source.slice(begin,end)+"\nreturn server;")(...Object.values(stubs));
}
const request=(headers={},method="GET",url="/pairing",ip="127.0.0.1")=>({method,url,headers:{host:"127.0.0.1:4178",...headers},socket:{remoteAddress:ip}});
const run=async req=>{
 const res={headers:{},status:0,body:"",setHeader(k,v){this.headers[k.toLowerCase()]=v},writeHead(status,h={}){this.status=status;for(const [k,v] of Object.entries(h))this.setHeader(k,v)},end(body=""){this.body=body}};
 await handler()(req,res);return res;
};
test("untrusted web Origin cannot obtain the synthetic local pairing token",async()=>{
 const r=await run(request({origin:"https://untrusted.invalid"}));
 assert.equal(r.status,403);assert(!r.body.includes(fixture));assert.notEqual(r.headers["access-control-allow-origin"],"*");assert.equal(r.headers["access-control-allow-origin"],undefined);
});
test("loopback socket alone is insufficient: tunneled host, forwarding indicators, aliases and cross-site navigation denied",async()=>{
 const cases=[
  request({origin:"http://127.0.0.1:4177",host:"tunnel.invalid"}),request({origin:"http://127.0.0.1:4177","x-forwarded-for":"203.0.113.1"}),request({origin:"http://127.0.0.1:4177","x-forwarded-host":"tunnel.invalid"}),
  request({origin:"http://127.0.0.1:4177","forwarded":"for=203.0.113.1"}),request({origin:"http://127.0.0.1:4177","cf-connecting-ip":"203.0.113.1"}),request({"sec-fetch-site":"cross-site"}),
  request({referer:"https://outside.invalid/"}),request({origin:"null"}),request(),request({origin:"http://127.0.0.1:4999"}),
  request({origin:"http://127.0.0.1:4177"},"GET","/pairing?alias=1"),request({origin:"http://127.0.0.1:4177"},"GET","/x/../pairing"),request({origin:"http://127.0.0.1:4177"},"GET","http://127.0.0.1:4178/pairing"),
  request({origin:"http://127.0.0.1:4177"},"GET","/pairing","192.0.2.1"),request({origin:"http://127.0.0.1:4177"},"POST"),
  request({origin:"https://outside.invalid","access-control-request-method":"GET"},"OPTIONS")
 ];
 for(const req of cases){const r=await run(req);assert.equal(r.status,403,JSON.stringify({url:req.url,method:req.method,headers:req.headers}));assert(!r.body.includes(fixture));assert.equal(r.headers["access-control-allow-origin"],undefined);}
});
test("exact local desktop Origin (also explicit local CLI) continues pairing; missing Origin denied",async()=>{
 const cli=await run(request({origin:"http://127.0.0.1:4177"}));assert.equal(cli.status,200);assert.deepEqual(JSON.parse(cli.body),{port:4178,token:fixture});assert.equal(cli.headers["access-control-allow-origin"],"http://127.0.0.1:4177");assert.equal(cli.headers["cache-control"],"no-store");
 const noOrigin=await run(request());assert.equal(noOrigin.status,403);assert(!noOrigin.body.includes(fixture));assert.equal(noOrigin.headers["access-control-allow-origin"],undefined);
 for(const origin of ["http://127.0.0.1:4177","http://localhost:4177","http://[::1]:4177"]){
  const r=await run(request({origin,host:"localhost:4178"},"GET","/pairing","::ffff:127.0.0.1"));assert.equal(r.status,200);assert.equal(JSON.parse(r.body).token,fixture);
  assert.equal(r.headers["access-control-allow-origin"],origin);assert.equal(r.headers.vary,"Origin");
 }
 const options=await run(request({origin:"http://127.0.0.1:4177","access-control-request-method":"GET"},"OPTIONS"));
 assert.equal(options.status,204);assert.equal(options.body,"");assert.equal(options.headers["access-control-allow-origin"],"http://127.0.0.1:4177");assert.equal(options.headers["access-control-allow-methods"],"GET");
});
test("paired mobile project access still checks Bearer and leaves the authorized private authority isolated",async()=>{
 assert(access.authenticateMobileBearer("Bearer "+fixture,fixture));assert(!access.authenticateMobileBearer("Bearer wrong",fixture));
 const headers=access.projectProxyHeaders({origin:"null","authorization":"Bearer "+fixture,"x-noctan-mobile-project":"spoof"},true);
 assert.equal(headers.authorization,undefined);assert.equal(headers.origin,undefined);assert.notEqual(headers["x-noctan-mobile-project"],"spoof");
 assert(access.isAuthorizedMobileProjectRequest({headers,method:"POST",url:"/api/projects/p/coordinator",socket:{remoteAddress:"127.0.0.1"}}));
 // Invalid bearer still returns the general Android CORS context, not token.
 const bad=await run(request({origin:"null",authorization:"Bearer wrong"},"GET","/api/projects","192.0.2.1"));
 assert.equal(bad.status,401);assert.equal(bad.headers["access-control-allow-origin"],"*");assert(!bad.body.includes(fixture));
});

