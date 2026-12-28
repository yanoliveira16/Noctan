# Importar projetos do Claude para Noctan (metadados)
 
A importação é **assistida, local e individual**; não é sincronização da conta Claude, não importa conversas, arquivos, Artifacts, tarefas Duet nem executa um modelo. Não conhecemos um contrato público de exportação de projetos que permita parsear diretamente os ZIPs do Claude.
 
O [guia oficial do Claude](https://support.claude.com/en/articles/9450526-export-your-claude-data) explica exportar dados em Configurações > Privacidade pelo desktop/web; a exportação chega por e-mail e exige sessão no download. A exportação pode incluir conversas e dados da conta, inclusive conversas/notas/tarefas Duet em planos elegíveis, mas não os arquivos originais. Não carregue esse arquivo inteiro no Noctan, sobretudo se contém dados da empresa. Não houve acesso à conta ou amostra de exportação real.
 
## Uso
1. Escolha os projetos que realmente quer transferir. Abra o projeto correspondente no Claude e copie apenas seus metadados permitidos; se desejar, peça ao Claude: “Prepare um manifesto JSON Noctan versão 1 com os metadados dos projetos que autorizei: nome, descrição, instruções, contexto, repositório, sugestão de pasta e compartilhamento de contexto recente. Não inclua conversas, anexos, credenciais nem conteúdo não autorizado. Não invente campos ou dados que não tenha.”
2. Crie um arquivo JSON (UTF-8, máximo 512 KiB). Campos opcionais podem ficar vazios; exemplo sintético:
 
```json
{
  "schemaVersion": 1,
  "projects": [{
    "name": "Projeto de exemplo",
    "description": "Descrição",
    "repo": "owner/repo",
    "workspace": "",
    "instructions": "Instruções revisadas",
    "context": "",
    "shareThreadContext": false
  }]
}
```
 
3. No Noctan desktop, Projetos > Importar projetos. Selecione o JSON. A prévia exibe cada projeto e seu texto antes de gravar; abra Instruções e Contexto. Se desejar, digite a pasta **local existente** deste computador (a pasta da origem só aparece como sugestão). Sem informar pasta, herda configuração global nas conversas manuais; encaminhamento externo exige uma pasta própria no projeto.
4. Se desejar, marque compartilhar contexto recente apenas dentro dele (desligado por padrão nesta importação). Marque a revisão individual e clique “Importar este projeto”. Repita apenas nos projetos escolhidos. Um nome já existente, incluindo arquivado, nunca é sobrescrito; renomeie no próprio manifesto e faça nova prévia caso deseje criar um projeto distinto.
 
## Limites e privacidade
- O manifesto tem schemaVersion=1, de 1 a 30 projetos, apenas os campos acima; rejeita extras, nomes repetidos (normalizados), texto reconhecível como credencial e URLs de repo com credenciais. O detector de segredos é heurístico, **não garanta que todos os segredos serão detectados**.
- A interface usa apenas texto, nenhuma interpolação HTML, nenhuma conexão automática a Claude/GitHub, nenhum download/envio adicional. Metadados confirmados são gravados no armazenamento local normal do Noctan; instruções e contexto do projeto passam a orientar futuras conversas ali, portanto revise antes.
- A API aceita POST JSON com Host e Origin locais correspondentes. Prévia não consulta/dispara pastas ou grava projetos; assinatura HMAC do item tem validade de dez minutos e expira com reinício. O backend grava individualmente na mesma fila transacional de projetos manuais, com checagem de duplicata no momento da gravação. Não altera sessões existentes nem IDs.
- Não é possível importar ZIP, banco de dados, caminho para arquivo, transcript, vínculos de sessão ou um ID do Claude. A seleção é de um manifesto assistido; nenhum processo automático para copiar dados privados foi executado. Não há sync continuo, nem suporte ao desktop remoto via túnel neste fluxo.
 
## Verificação
`node --test tests/project-import.test.mjs`. Testes Node sobre armazenamento real em pasta temporária, parser, limites, validação, token, concorrência, deduplicação, interface DOM simulada e trecho real de roteamento do servidor. Nenhum Electron/Windows/Android, Claude ou export de conta real foi usado. Conferência de layout e uso no desktop ainda pendente.
