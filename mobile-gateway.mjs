import http from "node:http";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { mkdir } from "node:fs/promises";
import { loadSecret, saveSecret } from "./secure-key.mjs";
import {mobileProjectRoute,projectProxyHeaders,authenticateMobileBearer,readMobileProjectBody,localPairingRequest} from "./mobile-project-access.mjs";

const DATA = process.env.NOCTAN_DATA_DIR || join(homedir(), "AppData", "Roaming", "Noctan", "data");
const TOKEN_FILE = join(DATA, "mobile-token.dpapi");
const PORT = Number(process.env.NOCTAN_MOBILE_PORT || 4178);
const DESKTOP_PORT = Number(process.env.PORT || 4177);
const HOST = "0.0.0.0";

await mkdir(DATA, { recursive: true });
let token = await loadSecret(TOKEN_FILE).catch(() => null);
if (!token) {
  token = randomBytes(32).toString("base64url");
  await saveSecret(token, TOKEN_FILE);
}

const allowed = (method, path) => {
  if (method === "GET" && (path === "/api/status" || path === "/api/sessions" || path === "/api/sessions-summary" || path === "/api/pc-controller/status" || path === "/api/tunnel/status")) return true;
  if (method === "GET" && path.startsWith("/api/sessions/") && path.split("/").length === 4) return true;
  if (method === "GET" && /^\/api\/attachments\/[^/]+$/.test(path)) return true;
  if (method === "POST" && ["/api/run","/api/follow-up","/api/approve","/api/cancel"].includes(path)) return true;
  if (method === "POST" && /^\/api\/sessions\/[^/]+\/agents\/[^/]+\/messages$/.test(path)) return true;
  if (method === "PUT" && path === "/api/config") return true;
  return false;
};

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization,content-type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,OPTIONS");
  res.setHeader("Access-Control-Expose-Headers", "content-type");
}

// The local pairing handler deliberately runs before wildcard CORS for the
// Bearer-authenticated mobile API. Never reflect arbitrary Origin.
function handleLocalPairing(req,res){
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Vary","Origin");
  if(!localPairingRequest(req,PORT,DESKTOP_PORT)){
    res.writeHead(403,{"content-type":"application/json; charset=utf-8"});
    res.end(JSON.stringify({error:"Pareamento disponível apenas no Noctan local."}));
    return;
  }
  if(req.headers.origin)res.setHeader("Access-Control-Allow-Origin",req.headers.origin);
  if(req.method==="OPTIONS"){
    res.setHeader("Access-Control-Allow-Methods","GET");
    res.writeHead(204);res.end();return;
  }
  res.writeHead(200,{"content-type":"application/json; charset=utf-8"});
  res.end(JSON.stringify({port:PORT,token}));
}

function proxy(req, res, route=null, body=null) {
  const headers=projectProxyHeaders(req.headers,Boolean(route));
  if(body!==null){
    delete headers["transfer-encoding"];delete headers["content-length"];
    headers["content-length"]=String(body.length);headers["content-type"]="application/json";
  }
  const upstream = http.request({ hostname: "127.0.0.1", port: 4177, path: req.url, method: req.method, headers }, (up) => {
    const outHeaders = { ...up.headers, "access-control-allow-origin": "*", "access-control-expose-headers": "content-type" };
    res.writeHead(up.statusCode || 502, outHeaders);
    up.pipe(res);
  });
  upstream.on("error", (error) => {
    if (!res.headersSent) { cors(res); res.writeHead(502, { "content-type": "application/json" }); }
    res.end(JSON.stringify({ error: error.message }));
  });
  if(body!==null)upstream.end(body);else req.pipe(upstream);
}

const server = http.createServer(async (req, res) => {
  let url;try{url=new URL(req.url || "/", "http://localhost");}catch{res.writeHead(400);return res.end();}
  if(url.pathname==="/pairing")return handleLocalPairing(req,res);
  cors(res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  const auth = String(req.headers.authorization || "");
  if (!authenticateMobileBearer(auth,token)) {
    res.writeHead(401, { "content-type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ error: "Nao autorizado" }));
  }
  const route=mobileProjectRoute(req.method||"GET",req.url);
  // No normalized path or percent-encoded alias can enter the project routes.
  if ((url.pathname.startsWith("/api/projects")||/^\/api\/sessions\/[^/]+\/project$/.test(url.pathname))&&!route) {
    res.writeHead(403,{"content-type":"application/json"});return res.end(JSON.stringify({error:"Rota de projeto não permitida no celular"}));
  }
  if (!route&&!allowed(req.method || "GET", url.pathname)) {
    res.writeHead(403, { "content-type": "application/json; charset=utf-8" });
    return res.end(JSON.stringify({ error: "Rota nao permitida no controle movel" }));
  }
  let body=null;
  if(route&&req.method!=="GET"){
    try{body=await readMobileProjectBody(req,route.action);}
    catch{res.writeHead(400,{"content-type":"application/json"});return res.end(JSON.stringify({error:"Dados de projeto inválidos no celular. Configure a pasta no computador."}));}
  }
  proxy(req,res,route,body);
});

server.on("error", (error) => console.error("[mobile-gateway]", error));
server.listen(PORT, HOST, () => console.log("[Noctan Mobile] gateway em " + HOST + ":" + PORT));

export function getMobilePairingToken() { return token; }


