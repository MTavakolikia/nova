import ZAI from "z-ai-web-dev-sdk";
import type { AIProviderAdapter, ChatRequest, ModelInfo, ProviderStreamEvent } from "../types";

/**
 * Built-in "Nova Local" provider backed by the platform's managed model
 * gateway (z-ai-web-dev-sdk, OpenAI-compatible protocol). This provider needs
 * no user-supplied API key and makes the AI assistant functional out of the
 * box; enterprise deployments typically disable it in favor of their own
 * provider keys via env configuration.
 *
 * Streaming: the gateway supports `stream: true` (SSE). If a streaming call
 * fails mid-flight, the adapter falls back to a single completion and emits
 * it as one chunk — the client protocol is identical either way.
 */
export function createZaiAdapter(): AIProviderAdapter {
  const models: ModelInfo[] = [
    {
      modelKey: "glm-4.5-flash",
      displayName: "Nova Flash (managed)",
      contextWindow: 128000,
      supportsTools: false,
      supportsVision: true,
    },
    {
      modelKey: "glm-4.6",
      displayName: "Nova Pro (managed)",
      contextWindow: 200000,
      supportsTools: false,
      supportsVision: true,
    },
  ];

  return {
    key: "zai",
    displayName: "Nova (managed)",
    models,

    async *chat(req: ChatRequest): AsyncGenerator<ProviderStreamEvent, void, undefined> {
      const zai = await ZAI.create();
      const messages = req.messages.map((m) => ({ role: m.role as "system" | "user" | "assistant", content: m.content }));
      // The managed gateway does not expose server-side function calling;
      // tool flows use a prompt-based JSON protocol implemented in the
      // orchestration layer (see tools/orchestrator.ts).

      // Try streaming first. The SDK returns a ReadableStream of raw SSE
      // bytes — parse the `data:` frames here (OpenAI-compatible shape).
      try {
        const stream = await zai.chat.completions.create({
          model: req.model,
          messages,
          stream: true,
          thinking: { type: "disabled" },
        });
        if (stream instanceof ReadableStream) {
          const reader = stream.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let sawContent = false;
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() ?? "";
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith("data:")) continue;
              const payload = trimmed.slice(5).trim();
              if (!payload || payload === "[DONE]") continue;
              try {
                const parsed = JSON.parse(payload) as {
                  choices?: Array<{ delta?: { content?: string | null }; message?: { content?: string } }>;
                };
                const choice = parsed.choices?.[0];
                const text = choice?.delta?.content ?? choice?.message?.content;
                if (text) {
                  sawContent = true;
                  yield { type: "text-delta", text };
                }
              } catch {
                // non-JSON keepalive frames are ignored
              }
            }
          }
          if (sawContent) {
            yield { type: "usage", tokensIn: estimateTokens(req.messages.map((m) => m.content).join(" ")), tokensOut: estimateTokens("") };
            return;
          }
          // Stream produced no content → fall through to non-streaming.
        }
      } catch {
        // fall through to non-streaming completion
      }

      const completion = await zai.chat.completions.create({
        model: req.model,
        messages,
        thinking: { type: "disabled" },
        ...(req.signal ? {} : {}),
      });
      const text = (completion as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content ?? "";
      // Deliver the non-streamed result in chunks so the client protocol is
      // uniform across providers (documented in docs/architecture/ai.md).
      const CHUNK = 24;
      for (let i = 0; i < text.length; i += CHUNK) {
        yield { type: "text-delta", text: text.slice(i, i + CHUNK) };
        await new Promise((r) => setTimeout(r, 15));
      }
      yield {
        type: "usage",
        tokensIn: estimateTokens(req.messages.map((m) => m.content).join(" ")),
        tokensOut: estimateTokens(text),
      };
    },
  };
}

/** Rough token estimate (chars/4) — used only when the provider omits usage. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
