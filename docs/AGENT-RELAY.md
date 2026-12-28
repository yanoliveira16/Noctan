# Conector Agent Relay (Desktop)

O Noctan integra o [conector oficial Agent Relay](https://agentrelay.com/docs/claude-connector) com MCP e autorização do próprio usuário no navegador. Não há campo para workspace key, senha, client ID/secret ou token.

## Escopo e fluxo

1. Em Conectores/Plugins, clique em Conectar e abra o link HTTPS apresentado. No Agent Relay, escolha a identidade e o workspace que deseja autorizar.
2. O navegador retorna ao Noctan em `http://127.0.0.1:4177/api/connectors/agent-relay/callback` (porta local configurada). A sessão e o estado não são compartilhados com outras contas. Volte à janela do Noctan: só aparece Conectado após handshake MCP e listagem de ferramentas.
3. Peça uma operação do Agent Relay no chat GPT ou Claude. O Noctan expõe somente as ferramentas retornadas para a conexão autorizada. Cada chamada passa pela aprovação explícita local, inclusive se a permissão geral de outras ferramentas estiver em modo bypass. Aprovação em lote de outro pedido da mesma sessão não consome uma aprovação Relay pendente; o próprio cartão Relay só aceita aprovação individual.
4. Desconectar apaga a autorização local cifrada, invalida o proxy, fecha a sessão MCP e tenta revogar refresh/access tokens no servidor oficial. Se a revogação falhar, a interface indica código revocation-warning; o token fica somente em memória para repetir Desconectar. Se apagar o arquivo protegido falhar, local-delete-failed bloqueia nova conexão até repetir Desconectar. Nenhuma dessas falhas mantém a capability local. É possível revogar o acesso nas configurações do próprio Agent Relay.

Não há leitura de inbox automática, poll de mensagens, envio, execução de tarefa remota nem wake/push sem uma chamada solicitada. O conector **não** injeta mensagens recebidas diretamente em chats, nem assume que uma mensagem de outro agente é autorização para executar. A restauração no boot somente valida a conexão previamente autorizada e lista ferramentas; não inicia operação do Relay. Login/callback são do Desktop onde está o Noctan, não do APK remoto. O nome do agente/workspace não é inferido.

## Prova do protocolo

Em 27/12/2026 um POST initialize não autenticado ao recurso fixo `https://agentrelay.com/cloud/api/v1/mcp/shared-sessions` retornou HTTP 401, `scope="relay:mcp"` e a localização da metadata de recurso. Consultas GET públicas confirmaram:
- Resource metadata: `https://agentrelay.com/cloud/.well-known/oauth-protected-resource/cloud/api/v1/mcp/shared-sessions`.
- Issuer: `https://agentrelay.com/cloud`; metadata `https://agentrelay.com/.well-known/oauth-authorization-server/cloud`.
- Authorization: `https://agentrelay.com/cloud/oauth/authorize`; token: `https://agentrelay.com/cloud/api/oauth/token`; registro dinâmico: `https://agentrelay.com/cloud/api/oauth/register`; revogação: `https://agentrelay.com/cloud/api/oauth/revoke`.
- OIDC metadata confirma resposta de autorização por query, issuer no callback, S256, cliente público (token_endpoint_auth_method none), authorization_code/refresh_token. A solicitação usa exclusivamente `relay:mcp`, não `relay:agents` ou `relay:events`.

O SDK MCP 1.32.1 do lock é usado diretamente. O código valida o issuer/resource/URLs descobertos, impede requisições a outra origem ou redirecionamentos HTTP, valida state/issuer e deixa o SDK trocar o código com o verifier PKCE. Somente credenciais da conexão aprovada e metadata validada são persistidas via `secure-key.mjs` (DPAPI do usuário no Windows, Keychain/AES no macOS), nunca em config, histórico, headers do provedor ou logs. O app passa aos dois motores apenas a definição de um proxy localhost com capability aleatória efêmera revogada na desconexão, não o bearer externo. O proxy não aceita origem de navegador.

## Conferência ainda necessária

`node --test tests/agent-relay-connector.test.mjs` usa o SDK MCP 1.32.1 real e transporte HTTP simulado, incluindo DCR, PKCE, handshake/listagem, chamadas MCP pelo proxy, persistência/refresh, tentativa de issuer malicioso, expiração/replay e revogação. GETs e challenge da rede real foram confirmados sem autenticação; não realizamos registro OAuth, login ou troca de credencial real. É necessário testar o consentimento do workspace e callback desktop com a conta do usuário depois da revisão. Não se afirma que wake/entrega de mensagens funcionam automaticamente. Não há alteração de plano ou feature de lançamento de agentes.
