// Local, explicit metadata transfer. No Claude login, ZIP extraction, or
// model call. The raw manifest and preview stay in this modal until closed.
export const IMPORT_MAX_BYTES=512*1024;
export function mountProjectImport({doc=document,request,onImported=async()=>{}}) {
  const make=(tag,text,cls="")=>{const e=doc.createElement(tag);if(text!==undefined)e.textContent=text;if(cls)e.className=cls;return e;};
  const button=(label,fn,cls="ghost")=>{const b=make("button",label,cls);b.type="button";b.onclick=fn;return b;};
  const dialog=make("dialog",undefined,"projectImportDialog");
  dialog.setAttribute("aria-label","Importar projetos");
  Object.assign(dialog.style,{width:"min(760px,92vw)",maxHeight:"86vh",overflow:"auto",background:"#202020",color:"inherit",border:"1px solid #555",borderRadius:"14px",padding:"22px"});
  const close=()=>{if(busy)return;dialog.close();dialog.remove();};
  let busy=false, generation=0;
  const status=make("p","Selecione um manifesto JSON.","projectNotice");status.setAttribute("role","status");
  const rows=make("div");
  const title=make("h2","Importar projetos do Claude");
  const intro=make("p","Importe somente os projetos que você escolher. O Noctan não acessa sua conta Claude nem importa conversas, arquivos originais ou pastas automaticamente.");
  const guide=make("a","Como exportar meus dados do Claude");guide.href="https://support.claude.com/en/articles/9450526-export-your-claude-data";guide.target="_blank";guide.rel="noopener noreferrer";
  const instructions=make("p","Peça ao Claude para preparar um JSON só dos projetos que você autorizar, no formato abaixo. Não inclua senhas, chaves, conversas ou dados de trabalho sem permissão. O ZIP oficial ainda não é aceito diretamente.");
  const sample=make("pre",JSON.stringify({schemaVersion:1,projects:[{name:"Meu projeto",description:"",repo:"owner/repo",workspace:"",instructions:"",context:"",shareThreadContext:false}]},null,2));
  Object.assign(sample.style,{whiteSpace:"pre-wrap",overflowWrap:"anywhere",background:"rgba(0,0,0,.2)",padding:"12px"});
  const format=make("details");format.append(make("summary","Ver formato do manifesto"),sample);
  const label=make("label","Arquivo de projetos (JSON, até 512 KiB)");
  const file=make("input");file.type="file";file.accept=".json,application/json";file.id="projectImportFile";label.htmlFor=file.id;
  file.onchange=async()=>{
    const seq=++generation;rows.replaceChildren();const f=file.files?.[0];
    if(!f){status.textContent="Selecione um manifesto JSON.";return;}
    if(f.size>IMPORT_MAX_BYTES || !/\.json$/i.test(f.name)){status.textContent="Use um arquivo JSON de até 512 KiB.";return;}
    busy=true;file.disabled=true;status.textContent="Preparando prévia local...";
    try {
      const manifest=JSON.parse(await f.text());
      const response=await request("/api/projects/import/preview",{method:"POST",body:JSON.stringify(manifest)});
      if(seq!==generation)return;
      if(!Array.isArray(response?.projects))throw Error("Não foi possível preparar a prévia.");
      status.textContent=response.projects.length+" projeto(s) para revisar. Confirme cada um separadamente.";
      for(const item of response.projects){
        const p=item.project;
        const card=make("section");Object.assign(card.style,{padding:"14px",margin:"12px 0",border:"1px solid #555",borderRadius:"10px",overflowWrap:"anywhere"});
        card.append(make("h3",p.name),make("p",p.description||"Sem descrição"),make("p","Repositório: "+(p.repo||"não informado")));
        if(p.workspace)card.append(make("p","Pasta sugerida na origem (não conectada): "+p.workspace));
        for(const [key,value] of [["Instruções",p.instructions],["Contexto",p.context]]){
          const detail=make("details");const pre=make("pre",value||"(vazio)");Object.assign(pre.style,{whiteSpace:"pre-wrap",overflowWrap:"anywhere",maxHeight:"180px",overflow:"auto"});
          detail.append(make("summary",key),pre);card.append(detail);
        }
        const workspace=make("input");workspace.type="text";workspace.placeholder="Pasta local opcional; deixe em branco para herdar";
        const pathLabel=make("label","Pasta deste projeto neste computador");pathLabel.append(workspace);
        const share=make("input");share.type="checkbox";share.checked=false;
        const shareLabel=make("label","");shareLabel.append(share,make("span","Compartilhar contexto recente entre conversas deste projeto"));
        const check=make("input");check.type="checkbox";
        const checkLabel=make("label","");checkLabel.append(check,make("span","Revisei o repositório, as instruções e o contexto e autorizo importar este projeto."));
        const feedback=make("p",item.duplicate?"Já existe um projeto com este nome; não será substituído.":"Nenhuma conversa será transferida.");feedback.setAttribute("role","status");
        const submit=button("Importar este projeto",async()=>{
          if(!check.checked||item.duplicate||busy)return;
          busy=true;file.disabled=true;submit.disabled=true;
          try{
            await request("/api/projects/import/confirm",{method:"POST",body:JSON.stringify({project:p,token:item.token,confirm:true,workspace:workspace.value,shareThreadContext:share.checked})});
            feedback.textContent="Importado. As outras conversas e projetos não foram alterados.";
            workspace.disabled=share.disabled=check.disabled=submit.disabled=true;
            submit.textContent="Importado";
            await onImported().catch(()=>{feedback.textContent+=" Reabra a lista de projetos para atualizar."});
          }catch(err){feedback.textContent=err.message||"Não foi possível importar.";submit.disabled=false;}
          finally{busy=false;file.disabled=false;}
        },"primary");
        submit.disabled=true;check.onchange=()=>{submit.disabled=!check.checked||item.duplicate;};
        if(item.duplicate) workspace.disabled=share.disabled=check.disabled=true;
        card.append(pathLabel,shareLabel,checkLabel,feedback,submit);rows.append(card);
      }
    }catch(err){status.textContent=err?.name==="SyntaxError"?"JSON inválido. Use o formato do manifesto indicado acima.":err.message||"Não foi possível preparar a prévia.";}
    finally{busy=false;file.disabled=false;}
  };
  dialog.append(title,intro,guide,instructions,format,label,file,status,rows,button("Fechar",close));
  dialog.addEventListener("cancel",e=>{e.preventDefault();close();});
  doc.body.append(dialog);dialog.showModal();return dialog;
}
