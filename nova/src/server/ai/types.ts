/**
 * Provider-agnostic AI layer — core types.
 *
 * Every provider adapter consumes the same request shape and yields the same
 * stream event shape, so the orchestration layer never knows which vendor is
 * behind a conversation. API keys are read from server-side environment
 * variables ONLY and are never logged, serialized into responses, or exposed
 * to the client bundle.
 */

export interface ChatMessageInput {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** OpenAI-style tool call request (assistant role). */
  toolCalls?: Array<{ id: string; name: string; args: string }>;
  /** Tool result (tool role). */
  toolCallId?: string;
  name?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the `parameters` object (OpenAI function calling format). */
  parameters: Record<string, unknown>;
}

export type ProviderStreamEvent =
  | { type: "text-delta"; text: string }
  | { type: "tool-call"; id: string; name: string; args: string }
  | { type: "usage"; tokensIn: number; tokensOut: number }
  | { type: "error"; message: string };

export interface ChatRequest {
  model: string;
  messages: ChatMessageInput[];
  tools?: ToolSpec[];
  maxTokens?: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface ModelInfo {
  modelKey: string;
  displayName: string;
  contextWindow: number;
  supportsTools: boolean;
  supportsVision: boolean;
}

export interface AIProviderAdapter {
  key: string;
  displayName: string;
  models: ModelInfo[];
  chat(req: ChatRequest): AsyncGenerator<ProviderStreamEvent, void, undefined>;
}

export class AIProviderError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
    this.name = "AIProviderError";
  }
}

/** Parse an SSE byte stream into `data:` payload strings. */
export async function* sseLines(res: Response): AsyncGenerator<string, void, undefined> {
  if (!res.body) throw new AIProviderError("Empty response body");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("data:")) yield trimmed.slice(5).trim();
    }
  }
  if (buffer.trim().startsWith("data:")) yield buffer.trim().slice(5).trim();
}
