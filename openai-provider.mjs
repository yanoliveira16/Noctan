import OpenAI from "openai";
import { connectMcpTools } from "./mcp-client.mjs";

export async function runOpenAI({
  apiKey,
  model,
  effort,
  prompt,
  attachments = [],
  previousResponseId,
  instructions,
  mcpConfigPaths = [],
  mcpServers = {},
  localTools = [],
  signal,
  allowTools = true,
  approve,
  onTool,
  onPreview,
  onText,
  createClient = options => new OpenAI(options),
  connectTools = connectMcpTools,
}) {
  const client = createClient({ apiKey });
  const mcp = allowTools
    ? await connectTools(mcpConfigPaths, mcpServers)
    : { tools: [], call: async () => "", close: async () => {} };
  const local = new Map(allowTools ? localTools.map(t=>[t.name,t]) : []);
  const tools = allowTools
    ? [{ type: "web_search" }, ...mcp.tools.filter(t=>!local.has(t.name)), ...[...local.values()].map(t=>({type:"function",name:t.name,description:t.description,parameters:t.parameters,strict:false}))]
    : [];
  const content = [{ type: "input_text", text: prompt }];
  for (const item of attachments) {
    if (/^data:image\/(?:png|jpeg|webp|gif);base64,/.test(item.dataUrl || ""))
      content.push({ type: "input_image", image_url: item.dataUrl, detail: "auto" });
  }

  let response;
  let input = [{ role: "user", content }];
  const imageEvidence = [];
  const visibleBlocks = [];
  try {
    for (let turn = 0; turn < 20; turn += 1) {
      const stream = client.responses.stream(
        {
          model: model || "gpt-5.4",
          reasoning: { effort: effort || "medium" },
          instructions,
          input,
          tools,
          previous_response_id: turn === 0 ? previousResponseId : response?.id,
          store: true,
        },
        { signal },
      );
      // Only public output_text deltas. Reasoning, tool arguments and metadata
      // must never be rendered as a response. Preview is not a history record.
      let partial = "";
      for await (const event of stream) {
        if (signal?.aborted) throw signal.reason || Error("Execução cancelada");
        if (event.type !== "response.output_text.delta") continue;
        partial += String(event.delta || "");
        onPreview?.(partial);
      }
      response = await stream.finalResponse();
      if (signal?.aborted) throw signal.reason || Error("Execução cancelada");
      if (response.status === "failed" || response.status === "incomplete") {
        throw Error(response.error?.message || "A resposta do provedor não foi concluída.");
      }
      const completedText = response.output_text || "";
      if (completedText) {
        visibleBlocks.push(completedText);
        await onText?.(completedText);
      }
      const calls = (response.output || []).filter(
        (item) => item.type === "function_call",
      );
      if (!calls.length) {
        if (!visibleBlocks.length) {
          visibleBlocks.push("(Sem resposta textual)");
          await onText?.(visibleBlocks[0]);
        }
        return {
          text: visibleBlocks.map(text => text + "\n").join(""),
          responseId: response.id,
          usage: response.usage || null,
          imageEvidence,
        };
      }

      input = [];
      for (const call of calls) {
        let args = {};
        try {
          args = JSON.parse(call.arguments || "{}");
        } catch {}
        onTool?.(call.name, args);
        // Scoped tools only persist proposed tasks. They do not execute them.
        const proposed = local.get(call.name);
        const allowed = proposed ? !signal?.aborted : await approve(call.name, args);
        let output = "Negado pelo usuário.";
        if (allowed) {
          try {
            output = proposed ? JSON.stringify(await proposed.call(args)) : await mcp.call(call.name, args);
            imageEvidence.push(output);
          } catch (error) {
            output = `Erro da ferramenta: ${error.message}`;
          }
        }
        input.push({
          type: "function_call_output",
          call_id: call.call_id,
          output,
        });
      }
    }
    throw Error("A execução atingiu o limite de 20 rodadas de ferramentas.");
  } finally {
    await mcp.close();
  }
}
