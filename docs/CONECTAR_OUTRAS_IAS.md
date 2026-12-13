# Conectar outras IAs ao Noctan

Com o Noctan aberto, outras IAs **do mesmo PC** (Claude Code, Codex, Cursor, VS Code e qualquer cliente MCP com suporte a HTTP) podem usar:

- as ferramentas do **PC Controller** (`pc_controller_*`): arquivos, pastas, PowerShell, navegador etc. Vão direto ao PC, sem passar por IA e sem gastar créditos;
- `noctan_status`: confere se o Noctan está aberto e qual workspace está configurado;
- `handoff_to_noctan`: entrega uma tarefa inteira ao Noctan, que executa com o provedor e as ferramentas dele (gasta a API configurada no Noctan).

O endereço é sempre `http://127.0.0.1:4177/mcp`. Ele só aceita chamadas do próprio PC: páginas da internet e outras máquinas não entram.

> Isso dá acesso ao seu computador. Conecte só IAs em que você confia.

O jeito mais fácil: abra **Conectar tudo** no Noctan. No fim da tela há a seção **Conectar outras IAs neste PC**, com as configurações abaixo prontas para copiar.

## Claude Code

No terminal:

```powershell
claude mcp add --transport http --scope user noctan http://127.0.0.1:4177/mcp
```

Confira com `claude mcp list`. Se aparecer "Failed to connect", o Noctan está fechado.

## Codex

Em `~/.codex/config.toml` (no Windows, `%USERPROFILE%\.codex\config.toml`):

```toml
[mcp_servers.noctan]
url = "http://127.0.0.1:4177/mcp"
```

## Cursor, VS Code e outros clientes MCP

No arquivo `mcp.json` do cliente:

```json
{
  "mcpServers": {
    "noctan": {
      "url": "http://127.0.0.1:4177/mcp"
    }
  }
}
```

## ChatGPT

O ChatGPT roda na nuvem, então ele chega ao Noctan pelo Secure MCP Tunnel. Siga [CONECTOR_CHATGPT.md](CONECTOR_CHATGPT.md).

## Problemas comuns

- **Não conecta**: o Noctan precisa estar aberto (pode ficar minimizado na bandeja).
- **403 "Origem não autorizada"**: o cliente está chamando por outro endereço (IP da rede, nome do PC). Use exatamente `127.0.0.1:4177` ou `localhost:4177`.
- **Porta diferente**: se o Noctan foi iniciado com outra `PORT`, a tela **Conectar tudo** já mostra o endereço certo.
- **Ferramentas novas não aparecem**: depois de atualizar o Noctan, reinicie a IA cliente para ela reler a lista.
