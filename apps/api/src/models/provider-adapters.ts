import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel, ToolSet } from 'ai';
import type { Provider } from '../generated/prisma/client.js';
import { decrypt } from '../common/crypto.js';

export const PROVIDER_TYPES = ['ollama', 'openai_compatible', 'openai', 'anthropic', 'google', 'mock'] as const;
export type ProviderType = (typeof PROVIDER_TYPES)[number];

const DEFAULT_URL: Partial<Record<ProviderType, string>> = {
  ollama: 'http://localhost:11434',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  google: 'https://generativelanguage.googleapis.com/v1beta',
};

const baseUrl = (p: Provider) => (p.baseUrl || DEFAULT_URL[p.type as ProviderType] || '').replace(/\/+$/, '');
const apiKey = (p: Provider) => (p.apiKeyEnc ? decrypt(p.apiKeyEnc) : undefined);

const isGroq = (p: Provider) =>
  (p.type === 'openai_compatible' || p.type === 'openai') && !!p.baseUrl && new URL(p.baseUrl).hostname === 'api.groq.com';

/** True when the provider has its own built-in web search for this model. */
export function hasBuiltInSearch(p: Provider, modelId: string) {
  return p.type === 'google' || (isGroq(p) && modelId.startsWith('openai/gpt-oss'));
}

/**
 * The provider's built-in web search tool, else undefined:
 * Gemini's Google Search grounding, or Groq's browser search on GPT-OSS models.
 */
export function webSearchTools(p: Provider, modelId: string): ToolSet | undefined {
  if (!hasBuiltInSearch(p, modelId)) return undefined;
  if (p.type === 'google') {
    const google = createGoogleGenerativeAI({ apiKey: apiKey(p), baseURL: baseUrl(p) });
    return { google_search: google.tools.googleSearch({}) };
  }
  const groq = createGroq({ apiKey: apiKey(p), baseURL: baseUrl(p) });
  // @ai-sdk/groq bundles its own provider-utils copy, so its tool type differs nominally from ai's ToolSet.
  return { browser_search: groq.tools.browserSearch({}) } as unknown as ToolSet;
}

/** Builds an AI SDK model for a provider. `mock` is handled by the gateway, not here. */
export function languageModel(p: Provider, modelId: string): LanguageModel {
  switch (p.type as ProviderType) {
    case 'ollama':
      // Ollama serves an OpenAI-compatible API under /v1.
      return createOpenAICompatible({ name: 'ollama', baseURL: `${baseUrl(p)}/v1` }).chatModel(modelId);
    case 'openai':
    case 'openai_compatible':
      // Groq rejects reasoning fields the generic connector echoes back in multi-step tool use; its own connector handles them.
      if (isGroq(p)) return createGroq({ apiKey: apiKey(p), baseURL: baseUrl(p) })(modelId);
      return createOpenAICompatible({ name: p.name, baseURL: baseUrl(p), apiKey: apiKey(p) }).chatModel(modelId);
    case 'anthropic':
      return createAnthropic({ apiKey: apiKey(p), baseURL: baseUrl(p) })(modelId);
    case 'google':
      return createGoogleGenerativeAI({ apiKey: apiKey(p), baseURL: baseUrl(p) })(modelId);
    default:
      throw new Error(`Unsupported provider type: ${p.type}`);
  }
}

async function getJson(url: string, headers: Record<string, string> = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} from ${new URL(url).host}`);
  return res.json() as Promise<any>;
}

/** Lists model ids the provider offers. Used for "Test connection" and "Sync models". */
export async function listProviderModels(p: Provider): Promise<string[]> {
  const url = baseUrl(p);
  const key = apiKey(p);
  switch (p.type as ProviderType) {
    case 'mock':
      return ['mock-echo'];
    case 'ollama':
      return (await getJson(`${url}/api/tags`)).models.map((m: { name: string }) => m.name);
    case 'openai':
    case 'openai_compatible':
      return (await getJson(`${url}/models`, key ? { Authorization: `Bearer ${key}` } : {})).data.map((m: { id: string }) => m.id);
    case 'anthropic':
      return (await getJson(`${url}/models`, { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' })).data.map(
        (m: { id: string }) => m.id,
      );
    case 'google':
      return (await getJson(`${url}/models?pageSize=200`, { 'x-goog-api-key': key ?? '' })).models
        .filter((m: { supportedGenerationMethods?: string[] }) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m: { name: string }) => m.name.replace(/^models\//, ''));
    default:
      throw new Error(`Unsupported provider type: ${p.type}`);
  }
}

/**
 * Best guess at what a model can do with images, from its provider and id. Used when models are synced;
 * admins can correct it on the Models page.
 */
export function guessImageCapabilities(providerType: string, modelId: string) {
  const id = modelId.toLowerCase();
  const imageOutput = /image|nano-banana|imagen/.test(id) && !/tts|transcribe|embed/.test(id);
  let vision = false;
  if (providerType === 'google') vision = /^(gemini|gemma-[34])/.test(id) && !/tts|transcribe|embed|robotics|computer-use|lyria/.test(id);
  else if (providerType === 'anthropic') vision = id.startsWith('claude');
  else vision = /vision|vl\b|-vl-|llama-4|llava|pixtral|gpt-4o|gpt-4\.1|gpt-5|gemma-3|gemma-4|qwen.*vl/.test(id);
  return { supportsVision: vision || imageOutput, supportsImageOutput: imageOutput };
}
