import { getEnv } from "@/lib/env";
import type { AIProviderAdapter } from "./types";
import { createOpenAICompatibleAdapter } from "./providers/openai-compatible";
import { createAnthropicAdapter } from "./providers/anthropic";
import { createZaiAdapter } from "./providers/zai";

/**
 * Provider registry — builds adapters from server-side environment config.
 * A provider is enabled only when its API key is present. The built-in
 * managed provider ("zai") is always available. Keys NEVER leave this module.
 */

const MODEL_CATALOG: Record<string, Array<{ modelKey: string; displayName: string; contextWindow: number; supportsTools: boolean; supportsVision: boolean }>> = {
  openai: [
    { modelKey: process.env.OPENAI_MODEL || "gpt-4o-mini", displayName: "OpenAI GPT-4o mini", contextWindow: 128000, supportsTools: true, supportsVision: true },
    { modelKey: "gpt-4o", displayName: "OpenAI GPT-4o", contextWindow: 128000, supportsTools: true, supportsVision: true },
  ],
  openrouter: [
    { modelKey: "openai/gpt-4o-mini", displayName: "OpenRouter · GPT-4o mini", contextWindow: 128000, supportsTools: true, supportsVision: true },
    { modelKey: "anthropic/claude-3.5-sonnet", displayName: "OpenRouter · Claude 3.5 Sonnet", contextWindow: 200000, supportsTools: true, supportsVision: true },
    { modelKey: "google/gemini-2.0-flash-001", displayName: "OpenRouter · Gemini 2.0 Flash", contextWindow: 1000000, supportsTools: true, supportsVision: true },
  ],
  anthropic: [
    { modelKey: "claude-sonnet-4-5-20250929", displayName: "Claude Sonnet 4.5", contextWindow: 200000, supportsTools: true, supportsVision: true },
    { modelKey: "claude-3-5-haiku-20241022", displayName: "Claude 3.5 Haiku", contextWindow: 200000, supportsTools: true, supportsVision: false },
  ],
  gemini: [
    { modelKey: "gemini-2.0-flash-001", displayName: "Gemini 2.0 Flash", contextWindow: 1000000, supportsTools: true, supportsVision: true },
    { modelKey: "gemini-1.5-pro-002", displayName: "Gemini 1.5 Pro", contextWindow: 2000000, supportsTools: true, supportsVision: true },
  ],
};

export function availableProviders(): AIProviderAdapter[] {
  const env = getEnv();
  const adapters: AIProviderAdapter[] = [createZaiAdapter()];

  if (env.OPENAI_API_KEY) {
    adapters.push(
      createOpenAICompatibleAdapter({
        key: "openai",
        displayName: "OpenAI",
        baseUrl: env.OPENAI_BASE_URL || "https://api.openai.com/v1",
        apiKey: env.OPENAI_API_KEY,
        models: MODEL_CATALOG.openai!,
      })
    );
  }
  if (env.OPENROUTER_API_KEY) {
    adapters.push(
      createOpenAICompatibleAdapter({
        key: "openrouter",
        displayName: "OpenRouter",
        baseUrl: "https://openrouter.ai/api/v1",
        apiKey: env.OPENROUTER_API_KEY,
        models: MODEL_CATALOG.openrouter!,
        defaultHeaders: { "HTTP-Referer": env.APP_URL, "X-Title": "Nova Messenger" },
      })
    );
  }
  if (env.GEMINI_API_KEY) {
    adapters.push(
      createOpenAICompatibleAdapter({
        key: "gemini",
        displayName: "Google Gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
        apiKey: env.GEMINI_API_KEY,
        models: MODEL_CATALOG.gemini!,
      })
    );
  }
  if (env.ANTHROPIC_API_KEY) {
    adapters.push(createAnthropicAdapter(env.ANTHROPIC_API_KEY, MODEL_CATALOG.anthropic!));
  }
  return adapters;
}

export function getAdapter(providerKey: string, modelKey: string): AIProviderAdapter | null {
  const providers = availableProviders();
  const provider = providers.find((p) => p.key === providerKey);
  if (!provider) return null;
  if (modelKey && !provider.models.some((m) => m.modelKey === modelKey)) return null;
  return provider;
}

export interface PublicModel {
  provider: string;
  providerName: string;
  modelKey: string;
  displayName: string;
  contextWindow: number;
  supportsTools: boolean;
  supportsVision: boolean;
}

/** Client-safe catalog — contains zero credential material. */
export function publicModelCatalog(): PublicModel[] {
  return availableProviders().flatMap((p) =>
    p.models.map((m) => ({
      provider: p.key,
      providerName: p.displayName,
      modelKey: m.modelKey,
      displayName: m.displayName,
      contextWindow: m.contextWindow,
      supportsTools: m.supportsTools,
      supportsVision: m.supportsVision,
    }))
  );
}
