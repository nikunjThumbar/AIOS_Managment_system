import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { LanguageModel } from 'ai';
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

/** Built-in web search tool for providers that have one (Gemini's Google Search grounding), else undefined. */
export function webSearchTools(p: Provider) {
  if (p.type !== 'google') return undefined;
  const google = createGoogleGenerativeAI({ apiKey: apiKey(p), baseURL: baseUrl(p) });
  return { google_search: google.tools.googleSearch({}) };
}

/** Builds an AI SDK model for a provider. `mock` is handled by the gateway, not here. */
export function languageModel(p: Provider, modelId: string): LanguageModel {
  switch (p.type as ProviderType) {
    case 'ollama':
      // Ollama serves an OpenAI-compatible API under /v1.
      return createOpenAICompatible({ name: 'ollama', baseURL: `${baseUrl(p)}/v1` }).chatModel(modelId);
    case 'openai':
    case 'openai_compatible':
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
