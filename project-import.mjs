import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { ProjectError, projectFields } from "./projects.mjs";
export const MAX_IMPORT_BYTES = 512 * 1024;
const MAX_PROJECTS = 30, TTL_MS = 10 * 60 * 1000;
const invalid = message => { throw new ProjectError(400, message); };
const keys = (value, required, optional=[]) => {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype ||
      required.some(k => !Object.hasOwn(value,k)) ||
      Object.keys(value).some(k => !required.includes(k) && !optional.includes(k)))
    invalid("Estrutura inválida. Use o manifesto Noctan versão 1.");
};
export const projectNameKey = name => String(name).normalize("NFKC").trim().toLowerCase();
const candidateFields = ["name","description","instructions","context","workspace","repo","shareThreadContext"];
const candidate = async input => {
  keys(input, ["name"], candidateFields.slice(1));
  // Workspace from an external computer is only displayed as a suggestion.
  // Never stat or read it during preview; only validate on explicit confirmation.
  const workspace = input.workspace ?? "";
  if (typeof workspace !== "string" || workspace.length > 2048 || workspace.includes("\0") || (Object.hasOwn(input,"workspace") && typeof input.workspace !== "string"))
    invalid("Sugestão de pasta inválida.");
  for (const field of ["name","description","instructions","context","repo"]) {
    if (Object.hasOwn(input, field) && typeof input[field] !== "string") invalid("Campo inválido: "+field);
  }
  if (/[\x00-\x1f\x7f]/.test(input.name)) invalid("Nome contém caracteres de controle.");
  const {name,description,instructions,context,repo,shareThreadContext} = await projectFields({...input,workspace:"",shareThreadContext:input.shareThreadContext===undefined?false:input.shareThreadContext});
  // These values become future model guidance. Fail closed on common
  // credential patterns rather than silently importing/redacting instructions.
  if (/\b(?:sk-ant-|sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/-]{8,}|(?:api.?key|password|secret|token|authorization)\s*[:=]\s*[^\s,;]+/i.test([name,description,instructions,context].join("\n")))
    invalid("O manifesto parece conter credenciais. Remova-as antes de importar.");
  return {name,description,instructions,context,workspace:workspace.trim(),repo,shareThreadContext};
};
export const canImportFrom = ({host,origin,method,contentType}, port) =>
  method === "POST" && ["127.0.0.1:"+port,"localhost:"+port].includes(host) &&
  origin === "http://"+host && /^application\/json(?:\s*;|\s*$)/i.test(contentType || "");
export async function readImportBody(req) {
  const parts=[]; let size=0;
  for await (const chunk of req) {
    const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    size+=buffer.length;
    if(size>MAX_IMPORT_BYTES) throw new ProjectError(413,"Manifesto muito grande (máximo 512 KiB).");
    parts.push(buffer);
  }
  try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(parts)));}
  catch{invalid("Selecione um manifesto JSON UTF-8 válido.");}
}
export function createProjectImporter(store, { clock=Date.now, secret=randomBytes(32) }={}) {
  const sign = (p, until) => createHmac("sha256",secret).update(JSON.stringify([until,p])).digest("hex");
  return {
    async preview(body) {
      keys(body,["schemaVersion","projects"]);
      if(body.schemaVersion!==1 || !Array.isArray(body.projects) || !body.projects.length || body.projects.length>MAX_PROJECTS)
        invalid("Use de 1 a 30 projetos no manifesto versão 1.");
      const rows = await Promise.all(body.projects.map(candidate));
      const names = new Set();
      for (const p of rows) {
        const n=projectNameKey(p.name);
        if(names.has(n)) invalid("Há nomes de projeto repetidos no manifesto.");
        names.add(n);
      }
      const existing = new Set((await store.list()).map(p=>projectNameKey(p.name)));
      const until = clock()+TTL_MS;
      return {schemaVersion:1,expiresAt:until,projects:rows.map(project=>({
        project,duplicate:existing.has(projectNameKey(project.name)),token:until+"."+sign(project,until)
      }))};
    },
    async confirm(body) {
      keys(body,["project","token","confirm","workspace","shareThreadContext"]);
      if(body.confirm!==true || typeof body.token!=="string" || typeof body.workspace!=="string" ||
         body.workspace.length>2048 || body.workspace.includes("\0") || typeof body.shareThreadContext!=="boolean")
        invalid("Revise e confirme este projeto individualmente.");
      const p=await candidate(body.project);
      const m=body.token.match(/^(\d{1,16})\.([a-f0-9]{64})$/);
      if(!m || +m[1]<clock() || +m[1]>clock()+TTL_MS || !timingSafeEqual(Buffer.from(m[2],"hex"),Buffer.from(sign(p,+m[1]),"hex")))
        throw new ProjectError(409,"A prévia mudou ou expirou. Revise novamente.");
      const workspace=body.workspace.trim();
      // No UNC/device paths on import. Ordinary project editor can configure
      // other valid paths deliberately after import.
      if (/^(?:[\\/]{2}|\\\?)/.test(workspace)) invalid("Informe uma pasta local, não um caminho de rede ou dispositivo.");
      return store.createImported({...p,workspace,shareThreadContext:body.shareThreadContext});
    }
  };
}
