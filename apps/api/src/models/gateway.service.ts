import { BadRequestException, Injectable } from '@nestjs/common';
import { generateText, type ModelMessage } from 'ai';
import { PrismaService } from '../prisma/prisma.service.js';
import { languageModel, webSearchTools } from './provider-adapters.js';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateRequest {
  organizationId: string;
  aiModelId: string;
  system?: string;
  messages: ChatMessage[];
  temperature?: number | null;
  maxOutputTokens?: number | null;
  agentId?: string;
  agentVersionId?: string;
  userId?: string;
  /** Let the model search the web (only providers with a built-in search tool). */
  webSearch?: boolean;
  /** How hard the model "thinks" before answering; lower is faster. */
  reasoning?: string | null;
  source: 'playground' | 'test' | 'workflow' | 'api';
}

const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/**
 * The single path for every model call in AIOS. It resolves the provider,
 * runs the call, and records tokens, cost, latency and errors in ModelCall.
 */
@Injectable()
export class GatewayService {
  constructor(private readonly db: PrismaService) {}

  async generate(req: GenerateRequest) {
    const model = await this.db.aiModel.findFirst({
      where: { id: req.aiModelId, organizationId: req.organizationId },
      include: { provider: true },
    });
    if (!model) throw new BadRequestException('Model not found');
    if (!model.enabled || !model.provider.enabled) throw new BadRequestException('Model or provider is disabled');

    if (req.webSearch && !webSearchTools(model.provider))
      throw new BadRequestException('Web search needs a Google Gemini model. Pick one on the agent, or turn web search off.');

    const started = Date.now();
    let text = '';
    let sources: { url: string; title?: string }[] = [];
    let inputTokens = 0;
    let outputTokens = 0;
    let error: string | undefined;

    try {
      if (model.provider.type === 'mock') {
        // Offline test model: echoes the last user message.
        const last = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
        text = `[mock] ${req.system ? `(${req.system.slice(0, 40)}…) ` : ''}You said: ${last}`;
        inputTokens = estimateTokens((req.system ?? '') + req.messages.map((m) => m.content).join(''));
        outputTokens = estimateTokens(text);
      } else {
        const result = await generateText({
          model: languageModel(model.provider, model.modelId),
          system: req.system,
          messages: req.messages as ModelMessage[],
          temperature: req.temperature ?? undefined,
          maxOutputTokens: req.maxOutputTokens ?? undefined,
          abortSignal: AbortSignal.timeout(300_000), // local CPU models are slow
          ...(req.webSearch && { tools: webSearchTools(model.provider) }),
          ...(req.reasoning && model.provider.type === 'google' && {
            providerOptions: { google: { thinkingConfig: { thinkingLevel: req.reasoning } } },
          }),
        });
        text = result.text;
        // De-duplicated web pages the answer was grounded on.
        const seen = new Set<string>();
        sources = result.sources.flatMap((src) =>
          src.sourceType === 'url' && !seen.has(src.url) && seen.add(src.url) ? [{ url: src.url, title: src.title }] : [],
        );
        inputTokens = result.usage.inputTokens ?? 0;
        outputTokens = result.usage.outputTokens ?? 0;
      }
    } catch (e) {
      error = (e as Error).message?.slice(0, 1000) || 'Unknown error';
    }

    const latencyMs = Date.now() - started;
    const costUsd = (inputTokens * model.inputPricePerM + outputTokens * model.outputPricePerM) / 1_000_000;
    const call = await this.db.modelCall.create({
      data: {
        organizationId: req.organizationId,
        aiModelId: model.id,
        agentId: req.agentId,
        agentVersionId: req.agentVersionId,
        userId: req.userId,
        source: req.source,
        inputTokens,
        outputTokens,
        costUsd,
        latencyMs,
        status: error ? 'error' : 'ok',
        error,
      },
    });

    if (error) throw new BadRequestException(`Model call failed: ${error}`);
    return { text, sources, callId: call.id, model: model.displayName, inputTokens, outputTokens, costUsd, latencyMs };
  }
}
