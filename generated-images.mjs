import { copyFile, mkdir, readFile, readdir, stat, realpath, open } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";

const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp|gif)$/i;
const ABSOLUTE_IMAGE_PATH = /(?:file:\/\/\/)?(?:[A-Za-z]:[\\/]|\/)[^<>"'|\r\n]*?\.(?:png|jpe?g|webp|gif)\b/gi;
const VIDEO_EXTENSION = /\.(?:mp4|webm)$/i;
const ABSOLUTE_VIDEO_PATH = /(?:file:\/\/\/)?(?:[A-Za-z]:[\\/]|\/)[^<>"'|\r\n]*?\.(?:mp4|webm)\b/gi;
const ABSOLUTE_HTML_PATH = /(?:file:\/\/\/)?(?:[A-Za-z]:[\\/]|\/)[^<>"'|\r\n]*?\.html?\b/gi;

function textValues(value, output = [], depth = 0) {
  if (depth > 8 || output.length > 500) return output;
  if (typeof value === "string") {
    if (value.length <= 200_000 && !value.startsWith("data:image/")) output.push(value);
    return output;
  }
  if (Array.isArray(value)) for (const item of value) textValues(item, output, depth + 1);
  else if (value && typeof value === "object") {
    for (const item of Object.values(value)) textValues(item, output, depth + 1);
  }
  return output;
}

export function generatedImagePathCandidates(value, workspace = "") {
  const candidates = new Set();
  for (const text of textValues(value)) {
    const trimmed = text.trim().replace(/^['"`]|['"`]$/g, "");
    if (IMAGE_EXTENSION.test(trimmed) && trimmed.length < 4096) {
      candidates.add(isAbsolute(trimmed) ? trimmed : resolve(workspace || ".", trimmed));
    }
    for (const match of text.matchAll(ABSOLUTE_IMAGE_PATH)) {
      let candidate = match[0].replace(/^file:\/\/\//i, "");
      try { candidate = decodeURIComponent(candidate); } catch {}
      candidates.add(candidate);
    }
  }
  return [...candidates];
}

// Import only newly produced videos inside the actual run workspace. Absolute
// paths cited by another session, private folders or symlinks escaping the
// workspace are not automatically attached. External URLs remain normal links.
export async function importGeneratedVideos({evidence,workspace,attachmentsDir,since=0}) {
  if(!workspace||!isAbsolute(workspace))return [];
  const root=await realpath(workspace).catch(()=>null);
  if(!root)return [];
  const paths=new Set();
  for(const text of textValues(evidence)){
    const trimmed=text.trim().replace(/^['"`]|['"`]$/g,"");
    if(VIDEO_EXTENSION.test(trimmed)&&trimmed.length<4096&&!/^https?:/i.test(trimmed))
      paths.add(isAbsolute(trimmed)?trimmed:resolve(root,trimmed));
    // Do not extract path-like substrings from remote URLs.
    if(/https?:\/\//i.test(text))continue;
    for(const match of text.matchAll(ABSOLUTE_VIDEO_PATH))paths.add(match[0].replace(/^file:\/\/\//i,""));
  }
  const saved=[],seen=new Set(),budget=100_000_000;
  let total=0;
  const normalized=p=>process.platform==="win32"?p.toLowerCase():p;
  for(const candidate of paths){
    if(saved.length>=4)break;
    const src=await realpath(candidate).catch(()=>null);
    if(!src||!normalized(src).startsWith(normalized(root.endsWith(sep)?root:root+sep))||!VIDEO_EXTENSION.test(src)||seen.has(normalized(src)))continue;
    seen.add(normalized(src));
    const info=await stat(src).catch(()=>null);
    if(!info?.isFile()||info.size<12||info.size>budget-total||info.mtimeMs<since)continue;
    const extension=extname(src).toLowerCase();
    const handle=await open(src,"r").catch(()=>null);
    if(!handle)continue;
    try{
      const bytes=Buffer.alloc(12);const {bytesRead}=await handle.read(bytes,0,12,0);
      if(bytesRead<12||extension===".mp4"&&bytes.subarray(4,8).toString()!=="ftyp"||extension===".webm"&&!bytes.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3])))continue;
    }finally{await handle.close();}
    await mkdir(attachmentsDir,{recursive:true});
    const safeBase=basename(src,extname(src)).replace(/[^A-Za-z0-9._-]+/g,"-").slice(0,80)||"video";
    const name="generated-"+safeBase+"-"+randomUUID()+extension;
    await copyFile(src,join(attachmentsDir,name));
    saved.push(name);total+=info.size;
  }
  return saved;
}

// `since` (ms): só importa arquivos criados/alterados depois disso, para uma imagem
// que já existia (ex.: o logo ao lado de um index.html lido) não virar "imagem gerada".
export async function importGeneratedImages({ evidence, workspace, attachmentsDir, since = 0 }) {
  const saved = [];
  const seen = new Set();
  const attachmentRoot = resolve(attachmentsDir);
  await mkdir(attachmentRoot, { recursive: true });
  const candidates = generatedImagePathCandidates(evidence, workspace);
  for (const text of textValues(evidence)) {
    for (const match of text.matchAll(ABSOLUTE_HTML_PATH)) {
      let htmlPath = match[0].replace(/^file:\/\/\//i, "");
      try { htmlPath = decodeURIComponent(htmlPath); } catch {}
      if (!existsSync(htmlPath)) continue;
      const html = await readFile(htmlPath, "utf8").catch(() => "");
      for (const sourceMatch of html.matchAll(/(?:src|href)=["']([^"']+\.(?:png|jpe?g|webp|gif)(?:\?[^"']*)?)["']/gi)) {
        const clean = sourceMatch[1].replace(/\?.*$/, "");
        if (!/^data:/i.test(clean)) candidates.push(isAbsolute(clean) ? clean : resolve(htmlPath, "..", clean));
      }
      // Generated preview pages commonly embed data URLs while writing the
      // original PNGs beside the HTML. Include those files as chat evidence.
      const siblings = await readdir(dirname(htmlPath), { withFileTypes: true }).catch(() => []);
      for (const sibling of siblings) {
        if (sibling.isFile() && IMAGE_EXTENSION.test(sibling.name)) {
          candidates.push(join(dirname(htmlPath), sibling.name));
        }
      }
    }
  }
  for (const candidate of candidates) {
    if (saved.length >= 20) break;
    const source = resolve(candidate);
    const key = source.toLowerCase();
    if (seen.has(key) || source === attachmentRoot || source.startsWith(attachmentRoot + sep)) continue;
    seen.add(key);
    if (!existsSync(source) || !IMAGE_EXTENSION.test(source)) continue;
    const info = await stat(source).catch(() => null);
    if (!info?.isFile() || info.size < 1 || info.size > 20_000_000 || info.mtimeMs < since) continue;
    const extension = extname(source).toLowerCase() || ".png";
    const safeBase = basename(source, extname(source)).replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80) || "imagem";
    const name = `generated-${safeBase}-${randomUUID()}${extension}`;
    await copyFile(source, join(attachmentRoot, name));
    saved.push(name);
  }
  if(since>0)saved.push(...await importGeneratedVideos({evidence,workspace,attachmentsDir,since}));
  return saved;
}
