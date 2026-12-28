# Agent Relay: identidade hosted e fila do coordenador (fase 2)

Base c88e31fa, continuação do #9. A conexão antiga provava OAuth/tools/list, não registro do participante. O novo caminho tenta identificar e registrar **somente o nome já aprovado no OAuth**. A recepção por polling tem um núcleo testado, mas não é iniciada nesta PR. Não há webhook, push, ACK de mensagem desconhecida, leitura de outras identidades, inferência ou envio automático.

## Prova e fonte

- [Conector oficial](https://dev.agentrelay.com/docs/claude-connector) e [guia Duet hosted](https://dev.agentrelay.com/blog/connect-claude-duet-to-agent-relay): shared-sessions, OAuth DCR, um nome autorizado por grant. Primeiro descubra capacidades; faça join usando o nome dessa conexão; consulte status e roster. Um roster não comprova entrega. Não inventar credencial/desktop_address.
- [Skill Duet](https://github.com/AgentWorkforce/skills/blob/main/skills/agent-relay-duet/SKILL.md): inbox compartilhada, leitura por chamada, ACK somente do delivery pertencente à conversa, resposta correlacionada pelo ID; sem push genérico. [Skill join-agent-relay](https://github.com/AgentWorkforce/skills/blob/main/skills/join-agent-relay/SKILL.md) esclarece que ACK usa delivery_id, não message_id.
- Em 28/12, a chamada de capability na conexão **ChatGPT** já autorizada pelo usuário indicou que join_relay, relay_status e check_relay_inbox estão no shared-sessions, e que a conexão relay-events tem OAuth separado. O roster dessa conexão documentou workspace_id, agents[].name/address/agent_id/is_mine e truncated. Nenhum ID, nome privado, token ou conteúdo do usuário foi copiado para código/testes. Isso não é uma prova do grant Noctan.
- O roster live por padrão pode omitir hosted que está entre chamadas. A consulta usa exact_agent e status all; só uma entrada própria com ID e endereço verificados é aceita. Se OAuth foi aprovado em outro workspace, desconectar/reconectar no workspace escolhido pelo usuário. Não unir grants nem usar o nome do cliente SDK como identidade.

## Integração de identidade agora

`agent-relay-connector.mjs` reutiliza o Client MCP e autorização existing. Após tools/list, `discoverHostedRelay` valida URL, auth_mode, scope e grupo de mensageria, chama join_relay com connection.agent_name, sem desktop_address, valida relay_status e consulta roster própria. Input precisa estar anunciado no schema real; formato não reconhecido fica manual. O handshake não chama inbox, modelo ou send. A definição proxy e aprovação individual de tools permanecem.

GET status já existente, sem mudar server: `identityState:verified|unverified`, quando verified `agentName, agentAddress, workspaceId, agentId, inboxAvailable`, `delivery:"polling-only"`, `pollingActive:false`. Este último é intencional. Quando unverified, `identityCode` é código não sensível, sem inferir nome ou expor conteúdo. UI pode apresentar o nome somente no estado verificado e explicar que leitura ainda não foi testada. A configuração OAuth continua protegida e revogação mantém comportamento antigo.

## Núcleo de polling, contrato injetável e BLOQUEIOS reais

`agent-relay-hosted.mjs`: `createHostedInboxTransport`, `createRelayCoordinatorInbox`. O conector fornece `hostedInboxTransport(normalizePage)` preso à geração atual; disconnect invalida. A leitura com check_relay_inbox não manda ACK; o ACK só usa delivery_id já anotado duravelmente e a identidade current. Não chamar por modelo nem sem adapter.

O shared-sessions **não tem cursor de relay-events documentado**; usa delivery_id pendente e ledger. O cursor de outra fachada não se aplica. O contrato real completo do resultado de check_relay_inbox ainda não foi observado no Noctan. O adapter local deve verificar o schema anunciado e, em uma leitura autorizada do Noctan, confirmar formato, identidade recebida, sender ID e DM; a função normalizePage deve converter exclusivamente esses campos verificados em:
```js
{binding:{workspaceId,agentId,agentName}, deliveries:[
 {deliveryId, messageId, senderId, senderName, workspaceId, recipientId, kind:"dm", replyTo:null /* ou ID real */, text}
]}
```
Não deduzir ID a partir de texto, não converter nome em autorização, não interpretar broadcasts/channels como DM. Deixar desconhecido pendente e não reconhecer. O adapter não está ligado ao UI/servidor; não existe consulta automática ativa.

A configuração local, após escolha explícita do usuário: `{enabled:true,replyMode:"notes-only",workspaceId,agentId,agentName,revision,routes:[{senderId,projectId,sessionId}]}`. Uma rota por remetente explicitamente permitido, identidade e projeto são IDs, não texto ou título; novo consentimento muda revision. Nunca tirar outro projeto ou criar coordenador se inexistente. `verifyOwnedSender` verifica o remetente via roster da mesma conexão (ID estável e is_mine).

- Store injetado: `load():string|null`, `save(serialized)` atômico, protegido por DPAPI/Keychain no host, escopado a grant/workspace/agent. Persistência contém IDs, hash de payload, destino, revisão, estado staged/noted, não o corpo da DM. Sem auto-poda quando ledger cheia. Rejeitar ledger de outra identidade.
- `resolveCoordinator(projectId,sessionId)` retorna só sessão existente verificada: `{id,projectId,projectRole:"coordinator",workspaceConnected:true,archived:false}`. Se ativo, não iniciar outro turno. O módulo do #18 deverá fornecer esse resolver.
- `appendNotice({deliveryKey,projectId,sessionId,senderId,senderName,messageId,text,replyTo,revision,kind:"relay-notice",untrusted:true})` deve revalidar configuração & destino e deduplicar atomicamente pelo deliveryKey **na mesma gravação do aviso**, retornar `{durable:true}` somente depois. Representar como dado recebido, não como instrução de sistema/modelo; excluir de contexto automático. Nenhum pedido externo concede permissão. O sink precisa ser implementado/revisado pelo host (não server.mjs nesta PR).
- Um poll ativo, intervalo mínimo 60s e até 5min em falhas transitórias, sem IA no vazio; erros de identidade/schema/autorização param. Sem garantia de latência, quota Cloud desconhecida. Logout/revogação interrompe; usar um worker por conector. Recepção/reposta automática de modelos, publicação e execução não fazem parte deste código.
- Primeiro check real: ler schema e layout da inbox, verificar um DM inofensivo consentido de peer próprio, testar duplicata/restart/ACK, demonstrar que aviso aparece no coordenador existente sem abrir thread nova. Só então ligar com opt-in. ACK não é confirmação de uma resposta; sem auto-send.

## Testes

Node 24.24.0, MCP SDK 1.32.1 com OAuth e rede simulados, incluindo casos existentes do conector. `node --test tests/agent-relay-connector.test.mjs tests/agent-relay-hosted.test.mjs` em cópias LF e CRLF: 26/26 em cada. Identidade: grant, nome, roster offline, escopo errado, ferramenta ausente, callback/proxy/revogar, pacote. Fila: sem normalizer não lê, serialização, duplicatas, payload conflitante, disco/ACK incertos, consentimento revogado, sem projeto, remetente não próprio/canal/DM inválida e stop em voo. Não se usou máquina do usuário, conta real Noctan, chamadas OpenAI/Anthropic, CI ou release. Este teste não demonstra disponibilidade do formato real da inbox, entrega, persistência de sistema operacional ou UI.

## Candidato combinado #18 + #19

Base do coordenador: 0b08e48c4c1f5c20352528070eb0a70b366fc76f, integra #19 b13c0700 e complementa diagnóstico/interface. UI agora mostra o endereço apenas após identidade verificada, sem dizer que entregas automáticas funcionam. O botão **Diagnosticar caixa de entrada (sem ACK)** exige ação explícita no modal; POST local com Origin exato e guard do conector. Faz uma leitura, sem reconhecer mensagens; retorna tipos e nomes de campos de uma lista fixa, valores eliminados, profundidade/amostra/volume limitados. Não retorna texto, IDs remetentes, credenciais, metadados livres nem erros do provedor. Não ativa polling. Não abrir webhook, mudar OAuth ou inventar wire.

Sink interno `appendCoordinatorRelayNotice` não tem rota pública e não é instanciado até o adapter/configuração real. Sob fila do projeto e lock de sessão, confirma conta, revisão, projeto/workspace existente, coordenador exato e idle, revalida; grava marker+aviso juntos em temporário sincronizado e rename, sem cópia por cima em erro. Recusa se execução iniciar, sessão/projeto ausente ou rota mudar. O aviso é display-only `role:system,kind:relay-notice`, texto tratado como dado não confiável/redigido, nunca anexado ao contexto de modelo (rebuild ou compartilhado), não altera pendingPrompt, indicador de cobrança/crash ou links de PR. Chave de dedup no mesmo registro, valida hash e autoria. Nenhum endpoint exposto para forjar mensagem externa; nenhum wake, modelo, DM ou nova thread.

Validação combinada: SDK real 1.32.1 em mocks offline, 78/78 LF e 78/78 CRLF (suites Relay connector/hosted, UI Connectors, Projects e coordinator, sink com arquivo real temporário); `node --check` server/connector/UI OK. Isso não é o suite inteiro de distribuição nem a execução real Noctan. A operação com dados reais, shape de uma DM nonce autorizada, recepção persistente end-to-end e envio/reply permanecem pendentes.

Após revisão, ACK também precisa de função verifyAcknowledgement local explicitamente validada no retorno real; sem ela não chama ACK. Resposta HTTP/MCP não-isError sozinha não confirma reconhecimento. O worker exige recibo interno accepted:true.

Regressão adicional: 135/135 em LF e 135/135 em CRLF, incluindo 14 suites legadas de história, sessão, permissões, chave reserva, progresso e UI. Duas extrações antigas falharam inicialmente por dependências ausentes nos mocks (o controle send do painel ligado à execução remota e a função isRelayNotice da mesclagem); mantidas as asserções anteriores, adicionado controle do botão e prova de dedup por chave. Não houve alteração de produção para tornar os testes verdes. O guard adicional de ACK exige verificador explícito, com teste de recibo não confirmado. Ainda não é o suite inteiro do release.
