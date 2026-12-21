import {
  AIProviderError, sseLines, type AIProviderAdapter, type ChatRequest, type ModelInfo, type ProviderStreamEvent,
} from "../types";

/**
 * OpenAI-compatible chat-completions adapter (streaming).
 *
 * Works for OpenAI (api.openai.com/v1), OpenRouter, Google Gemini's
 * OpenAI-compatible endpoint, and any self-hosted OpenAI-compatible server.
 * Tool calling uses the standard OpenAI function-calling protocol.
 */
export function createOpenAICompatibleAdapter(config: {
  key: string;
  displayName: string;
  baseUrl: string;
  apiKey: string;
  models: ModelInfo[];
  /** Provider-specific tweaks (e.g. Gemini requires no /chat/completions suffix change). */
  defaultHeaders?: Record<string, string>;
}): AIProviderAdapter {
  return {
    key: config.key,
    displayName: config.displayName,
    models: config.models,

    async *chat(req: ChatRequest): AsyncGenerator<ProviderStreamEvent, void, undefined> {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: req.messages.map((m) => {
          if (m.role === "tool") {
            return { role: "tool", content: m.content, tool_call_id: m.toolCallId };
          }
          if (m.role === "assistant" && m.toolCalls?.length) {
            return {
              role: "assistant",
              content: m.content || null,
              tool_calls: m.toolCalls.map((tc) => ({
                id: tc.id,
                type: "function",
                function: { name: tc.name, arguments: tc.args },
              })),
            };
          }
          return { role: m.role, content: m.content };
        }),
        stream: true,
        stream_options: { include_usage: true },
      };
      if (req.tools && req.tools.length > 0) {
        body.tools = req.tools.map((t) => ({
          type: "function",
          function: { name: t.name, description: t.description, parameters: t.parameters },
        }));
      }
      if (req.maxTokens) body.max_tokens = req.maxTokens;
      if (req.temperature !== undefined) body.temperature = req.temperature;

      let res: Response;
      try {
        res = await fetch(`${config.baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${config.apiKey}`,
            ...config.defaultHeaders,
          },
          body: JSON.stringify(body),
          signal: req.signal ?? AbortSignal.timeout(120_000),
        });
      } catch (err) {
        throw new AIProviderError(`Provider request failed: ${err instanceof Error ? err.message : "network error"}`);
      }
      if (!res.ok) {
        // Never surface the API key or raw provider internals.
        const text = await res.text().catch(() => "");
        throw new AIProviderError(
          `Provider error (${res.status}): ${text.slice(0, 300).replace(config.apiKey, "[redacted]")}`,
          res.status
        );
      }

      let tokensIn = 0;
      let tokensOut = 0;
      for await (const payload of sseLines(res)) {
        if (payload === "[DONE]") break;
        let parsed: {
          choices?: Array<{
            delta?: {
              content?: string | null;
              tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
            };
            finish_reason?: string | null;
          }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }
        if (parsed.usage) {
          tokensIn = parsed.usage.prompt_tokens ?? tokensIn;
          tokensOut = parsed.usage.completion_tokens ?? tokensOut;
        }
        const choice = parsed.choices?.[0];
        const delta = choice?.delta;
        if (delta?.content) {
          yield { type: "text-delta", text: delta.content };
        }
        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            if (tc.function?.name) {
              yield {
                type: "tool-call",
                id: tc.id ?? `call_${Math.random().toString(36).slice(2, 10)}`,
                name: tc.function.name,
                args: tc.function.arguments ?? "{}",
              };
            } else if (tc.function?.arguments) {
              // Streaming tool args continuation is buffered by the caller.
              yield { type: "tool-call", id: "", name: "", args: tc.function.arguments };
            }
          }
        }
      }
      yield { type: "usage", tokensIn, tokensOut };
    },
  };
}
