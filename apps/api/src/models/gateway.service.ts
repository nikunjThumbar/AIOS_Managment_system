import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { generateText, isStepCount, type ModelMessage } from 'ai';
import { PrismaService } from '../prisma/prisma.service.js';
import { languageModel, webSearchTools } from './provider-adapters.js';
import { buildResearchTools, collectSources, groqBrowsedPages, type ResearchTrace } from '../tools/research-tools.js';

/** Upper bound on model-tool round trips in one run. */
const MAX_TOOL_STEPS = 8;
/** Whole-call limit: one answer, or a full research run with several tool steps. */
const CALL_TIMEOUT_MS = 10 * 60_000;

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
  /** AIOS research tools the model may call (web_search, read_page, wikipedia). */
  tools?: string[];
  source: 'playground' | 'test' | 'workflow' | 'api';
}

const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/**
 * The single path for every model call in AIOS. It resolves the provider,
 * runs the call, and records tokens, cost, latency and errors in ModelCall.
 */
@Injectable()
export class GatewayService {
  private readonly log = new Logger('Gateway');

  constructor(private readonly db: PrismaService) {}

  async generate(req: GenerateRequest) {
    const model = await this.db.aiModel.findFirst({
      where: { id: req.aiModelId, organizationId: req.organizationId },
      include: { provider: true },
    });
    if (!model) throw new BadRequestException('Model not found');
    if (!model.enabled || !model.provider.enabled) throw new BadRequestException('Model or provider is disabled');

    if (req.webSearch && !webSearchTools(model.provider, model.modelId))
      throw new BadRequestException('Built-in web search needs a Gemini model or a Groq GPT-OSS model. Pick one on the agent, or turn it off.');

    const started = Date.now();
    let text = '';
    let sources: { url: string; title?: string }[] = [];
    const trace: ResearchTrace = { steps: [], sources: new Map(), searchResults: new Map() };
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
          abortSignal: AbortSignal.timeout(CALL_TIMEOUT_MS),
          // Free tiers often return temporary 429/503 "high demand" errors; retry with backoff before giving up.
          maxRetries: 5,
          ...((req.webSearch || req.tools?.length) && {
            tools: { ...(req.webSearch && webSearchTools(model.provider, model.modelId)), ...buildResearchTools(req.tools ?? [], trace) },
            stopWhen: isStepCount(MAX_TOOL_STEPS),
            onStepEnd: ({ toolCalls }: { toolCalls: { toolName: string }[] }) =>
              this.log.log(`${model.modelId} step done at ${((Date.now() - started) / 1000).toFixed(1)}s; tools: ${toolCalls.map((c) => c.toolName).join(', ') || 'none (final answer)'}`),
          }),
          ...(req.reasoning && model.provider.type === 'google' && {
            providerOptions: { google: { thinkingConfig: { thinkingLevel: req.reasoning } } },
          }),
        });
        text = result.text;
        // De-duplicated web pages the answer was grounded on.
        // Groq's built-in browser search reports the pages it used only in the raw response ("executed_tools").
        const browsed = groqBrowsedPages(result.steps.map((st) => st.response?.body));
        if (browsed.length) {
          this.log.log(`${model.modelId} browser search used ${browsed.length} pages`);
          // GPT-OSS cites with internal markers like 【1†L8-L15】 that mean nothing to readers.
          text = text.replace(/\s?【[^】]*】/g, '');
        }
        sources = collectSources(trace, [...result.sources, ...browsed], text);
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
    return { text, sources, steps: trace.steps, callId: call.id, model: model.displayName, inputTokens, outputTokens, costUsd, latencyMs };
  }
}
