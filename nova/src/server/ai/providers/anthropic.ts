import {
  AIProviderError, sseLines, type AIProviderAdapter, type ChatRequest, type ModelInfo, type ProviderStreamEvent,
} from "../types";

/**
 * Anthropic Messages API adapter (streaming, tool use).
 * API version header pinned; keys from ANTHROPIC_API_KEY (server-side only).
 */
export function createAnthropicAdapter(apiKey: string, models: ModelInfo[]): AIProviderAdapter {
  return {
    key: "anthropic",
    displayName: "Anthropic",
    models,

    async *chat(req: ChatRequest): AsyncGenerator<ProviderStreamEvent, void, undefined> {
      const system = req.messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
      const messages = req.messages
        .filter((m) => m.role !== "system")
        .map((m) => {
          if (m.role === "tool") {
            return {
              role: "user" as const,
              content: [
                {
                  type: "tool_result" as const,
                  tool_use_id: m.toolCallId ?? "",
                  content: m.content,
                },
              ],
            };
          }
          if (m.role === "assistant" && m.toolCalls?.length) {
            return {
              role: "assistant" as const,
              content: [
                ...(m.content ? [{ type: "text" as const, text: m.content }] : []),
                ...m.toolCalls.map((tc) => ({
                  type: "tool_use" as const,
                  id: tc.id,
                  name: tc.name,
                  input: safeJson(tc.args),
                })),
              ],
            };
          }
          return { role: m.role as "user" | "assistant", content: [{ type: "text" as const, text: m.content }] };
        });

      const body: Record<string, unknown> = {
        model: req.model,
        system: system || undefined,
        messages,
        max_tokens: req.maxTokens ?? 4096,
        stream: true,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...(req.tools && req.tools.length > 0
          ? {
              tools: req.tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.parameters,
              })),
            }
          : {}),
      };

      let res: Response;
      try {
        res = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify(body),
          signal: req.signal ?? AbortSignal.timeout(120_000),
        });
      } catch (err) {
        throw new AIProviderError(`Provider request failed: ${err instanceof Error ? err.message : "network error"}`);
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new AIProviderError(`Provider error (${res.status}): ${text.slice(0, 300).replace(apiKey, "[redacted]")}`, res.status);
      }

      let tokensIn = 0;
      let tokensOut = 0;
      for await (const payload of sseLines(res)) {
        let ev: {
          type?: string;
          delta?: { type?: string; text?: string };
          message?: { usage?: { input_tokens?: number; output_tokens?: number } };
          usage?: { input_tokens?: number; output_tokens?: number };
          content_block?: { type?: string; id?: string; name?: string; input?: unknown };
        };
        try {
          ev = JSON.parse(payload);
        } catch {
          continue;
        }
        if (ev.type === "message_start" && ev.message?.usage) {
          tokensIn = ev.message.usage.input_tokens ?? 0;
          tokensOut = ev.message.usage.output_tokens ?? 0;
        }
        if (ev.type === "content_block_start" && ev.content_block?.type === "tool_use") {
          yield { type: "tool-call", id: ev.content_block.id ?? "", name: ev.content_block.name ?? "", args: JSON.stringify(ev.content_block.input ?? {}) };
        }
        if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
          yield { type: "text-delta", text: ev.delta.text };
        }
        if (ev.type === "message_delta" && ev.usage) {
          tokensOut = ev.usage.output_tokens ?? tokensOut;
        }
      }
      yield { type: "usage", tokensIn, tokensOut };
    },
  };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
}
