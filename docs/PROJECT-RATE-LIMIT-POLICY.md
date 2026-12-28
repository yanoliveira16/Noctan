# Limite do provedor e uma eventual retomada segura — protótipo isolado

**Estado:** proposta/testes, não é funcionalidade de produção. Base #18 (projeto e
coordenador). Não foi importado pelo servidor, painel ou providers; não agenda
timer nem dispara rede/IA. Nenhuma alteração no agregado de Relay.

## O que dá para mostrar sem adivinhar

| Origem | Dado comprovável | Decisão |
| --- | --- | --- |
| Claude Agent SDK TypeScript | evento `rate_limit_event`: status, `resetsAt` e identidade da sessão; podem faltar campos; `errorCode=credits_required` é rejeição que exige compra; indicação de overage pode aparecer em warning | Mostrar reset somente quando timestamp válido vindo do evento real; warning não inicia trabalho; rejeição sem overage explicitamente desabilitado ou com créditos requeridos = manual. Nunca comprar crédito. |
| Claude Code Desktop | O comportamento de pausar workflows e continuar no reset não vale automaticamente para SDK/não interativo | Não alegar que Noctan já imita o recurso. Precisamos do callback verificado e autorização própria. |
| OpenAI API 429 | `error.code` e headers `retry-after-ms`/ `Retry-After`; `x-ratelimit-reset-*` por bucket informa janela, não prazo garantido de retry | Mostrar os resets por bucket claramente rotulados, sem ocultar incerteza. Só erro temporário explícito `rate_limit_exceeded` e delay válido permitem considerar uma tentativa. Nunca agendar por x-ratelimit-reset. |
| OpenAI quota/faturamento ou erro desconhecido | 429 também pode ser saldo/spend limit; ausência de retry não prova saldo | Manual. Não trocar chave, não mudar limite ou comprar crédito. Não confundir API e assinatura ChatGPT/Codex. |

Fontes oficiais (consultadas agora):
- [Claude SDK TypeScript — SDKRateLimitEvent](https://code.claude.com/docs/en/agent-sdk/typescript#sdkratelimitevent)
- [Claude SDK Python — unidade de timestamp Unix / RateLimitInfo](https://code.claude.com/docs/en/agent-sdk/python#ratelimitinfo)
- [Claude Code workflows — condições de auto-continuação](https://code.claude.com/docs/en/workflows)
- [OpenAI API — cabeçalhos, erro 429 e retry](https://developers.openai.com/api/docs/guides/rate-limits)
- [Anthropic API — limites temporários e de gasto](https://platform.claude.com/docs/en/api/rate-limits)

O Noctan atual usa API keys e SDK OpenAI/Claude, não a interface de Claude
Projects. A versão OpenAI travada no pacote não deve ser confundida com
callbacks mais novos documentados no SDK. A coleta proposta usa erro final
estruturado; na integração deve primeiro validar shape e versão local. O
servidor atual termina execução e apaga `inFlight` em erros, só reconhece texto
de billing para marcar bloqueio e não preserva metadados estruturados do 429.
O `projectBoard.limit.resetAt=null` é correto enquanto isso não existir.

## Contrato para integração futura

1. Capturar evento do SDK na sessão atual ou erro estruturado do provider antes
   de reduzir ao texto do erro; não aceitar data de prompt, tool output, Relay,
   campo preenchido pelo modelo ou endpoint externo. O módulo normaliza só campos
   necessários, nunca cabeçalhos brutos, chave, token ou texto do erro. Se não
   houver callback/shape com evidência, manter "limite detectado, reset não
   informado". Não usar timezone local para inventar hora.
2. Checkbox separado "Retomar 1 vez após o limite, só se nenhuma ação começou"
   desligado por padrão e explícito no lote autorizado. `credentialBinding` e
   `authorizationId` são versões opacas geradas pelo servidor (não reutilizar
   chave/token bruto); nova chave/projeto/modelo/revision revoga autorização.
   Se a identidade autenticada não puder ser fixada, não agendar.
3. Prova estrita de rejeição anterior à aceitação, nenhuma resposta aceita,
   nenhuma tool call, saída, artefato, efeito externo ou resultado ambíguo. A
   tarefa parcialmente executada vira manual com estado real para coordenador,
   mesmo se a próxima janela informada chegou. No futuro, desabilitar retries
   automáticos do SDK OpenAI naquela execução de lote antes de usar nossa política
   (por exemplo, cliente com `maxRetries:0`), não sobrepor retry ao SDK; Claude
   sem contabilização/verificação de tentativas internas = manual. Não interpretar
   uma falha após tool-call como autorização de refazer. Não reprocessar código
   parcialmente entregue ou repetir commit/deploy. O aplicativo precisa mostrar
   estado "Aguardando reset" distinto de "Executando"; reset previsto não prova
   que a conta já voltou.
4. Persistir pausa e evidência separada do checkpoint de crash: nunca usar
   `resumeInterrupted` para rate limit. Alterar futuramente:
   - `openai-provider.mjs`: captura estruturada, sem expor headers/raw credentials.
   - `server.mjs`: evento Claude no loop real, estados terminal/paused, registro
     de contador de efeitos e vínculo do lote, timer local sem polling de rede,
     limite de vagas e cancelamento/revogação. Fazer sob o lock durável do
     armazenamento: inserir pausa se ausente, nunca repor a mesma chave de
     autorização após claim, e CAS do módulo antes da tentativa. Se o app
     fechar entre claim e envio, informar revisão manual; sem reenvio.
   - `public/projects.js`: mostrar fonte/hora UTC convertida só para display,
     evidência por bucket, estado pago/desconhecido, cancelamento e checkbox
     separados do opt-in de recuperação após crash já criado em #18.
   - `project-coordinator.mjs`: não reportar "Concluída" quando pausa; retornar
     para coordenação apenas estado/trecho permitido e motivo fixo, não tokens.
   - `package.json`: incluir módulo no build somente quando conectado/testado.
5. Um claim durável por (projeto, tarefa, autorização). Claim ocorre antes de
   chamar o provider, usa a mesma sessão/mesma autorização, nunca renova
   autorização no segundo 429, mesmo se o próximo reset for informado. Uma falha
   ou ambiguidade manda para revisão manual. Verificar limite de seis tarefas e
   origem local/identidade no mesmo lock antes de executar. Não tentar se o
   usuário retirou consentimento, arquivou projeto, mudou caminho, credencial,
   modelo ou se conclusão/cancelamento aconteceu. Pausa vencida por mais de uma
   hora fica manual para evitar execução surpresa muito depois.
6. Só wire de produção depois de teste de integração mock local com perfil
   isolado e zero rede externa (duas tentativas simultâneas, reinício depois de
   claim, stop, cancelamento, 429 em tool e conta). Nenhuma hora verdadeira de
   reset das contas do Yan foi consultada, nem nenhuma execução efetiva.

## Testes

`node --test tests/project-rate-limit-policy.test.mjs`: 7 testes, incluindo
fixtures de evento SDK e erro API, headers informativos vs retry explícito,
overage/crédito/erro desconhecido, regras de prova e opt-in, troca de escopo,
CAS atômico em armazenamento simulado e replay após reboot. O ambiente de
trabalho é somente leitura, então executamos o mesmo código/fixtures em memória
com Node e imports data URI. Mock do armazenamento não prova a persistência no
app; nenhum timer, provider, Electron, PC, CI ou publicação executado.
