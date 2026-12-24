import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { generateText, isStepCount, type ModelMessage, type ToolSet } from 'ai';
import { PrismaService } from '../prisma/prisma.service.js';
import { decrypt } from '../common/crypto.js';
import {
  hasBuiltInSearch,
  languageModel,
  webSearchTools,
} from './provider-adapters.js';
import {
  buildResearchTools,
  collectSources,
  groqBrowsedPages,
  type ResearchTrace,
} from '../tools/research-tools.js';
import {
  buildActionTools,
  type ActionToolContext,
} from '../tools/action-tools.js';
import { RunStopped } from '../control/runs.js';
import {
  buildIntegrationTools,
  type IntegrationToolContext,
} from '../tools/integration-tools.js';
import { JUDGE_MARK, mockJudge } from '../evaluations/judge.js';
import {
  buildKnowledgeTools,
  type KnowledgeToolContext,
} from '../tools/knowledge-tools.js';

/** Upper bound on model-tool round trips in one run. */
const MAX_TOOL_STEPS = 8;
/** Whole-call limit: one answer, or a full research run with several tool steps. */
const CALL_TIMEOUT_MS = 10 * 60_000;

export interface ChatImage {
  data: Uint8Array;
  mediaType: string;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Images sent with this message (only models that can see images receive them). */
  images?: ChatImage[];
}

/** Turns AIOS messages into AI SDK messages; images become file parts of user messages. */
export function toModelMessages(messages: ChatMessage[]): ModelMessage[] {
  return messages.map((m) =>
    m.images?.length && m.role === 'user'
      ? {
          role: 'user' as const,
          content: [
            ...m.images.map((img) => ({
              type: 'file' as const,
              mediaType: img.mediaType,
              data: img.data,
            })),
            { type: 'text' as const, text: m.content || 'Look at this image.' },
          ],
        }
      : ({ role: m.role, content: m.content } as ModelMessage),
  );
}

export interface GenerateRequest {
  organizationId: string;
  aiModelId: string;
  /** Backup models tried in order when the main model fails (rate limit, quota, outage, bad tool call…). */
  fallbackModelIds?: string[];
  system?: string;
  messages: ChatMessage[];
  temperature?: number | null;
  maxOutputTokens?: number | null;
  agentId?: string;
  agentVersionId?: string;
  userId?: string;
  /** Use the main model's built-in web search (Gemini Google Search, Groq GPT-OSS browser search). */
  webSearch?: boolean;
  /** How hard the model "thinks" before answering; lower is faster. */
  reasoning?: string | null;
  /** AIOS research tools the model may call (web_search, read_page, wikipedia). */
  tools?: string[];
  source:
    'playground' | 'test' | 'workflow' | 'api' | 'task' | 'router' | 'eval';
  /** Aborts the call: the kill switch, a Stop button, or the agent's time limit. */
  abortSignal?: AbortSignal;
  /** Reports progress to the live run view. */
  onActivity?: (text: string, step?: boolean) => void;
  /** Agent policy limits. */
  limits?: { maxCostUsd?: number | null; maxSteps?: number | null };
  /** Needed by tools that ask a person for approval (send_email, http_request writes). */
  actionContext?: Omit<ActionToolContext, 'trace'>;
  /** Company knowledge and shared memory this agent may use (search_knowledge, recall_memory, remember). */
  knowledgeContext?: Omit<KnowledgeToolContext, 'trace'>;
  /** Connected systems this agent may use (MCP server tools, Slack). */
  integrationContext?: Omit<IntegrationToolContext, 'trace'>;
}

type ModelWithProvider = NonNullable<
  Awaited<ReturnType<PrismaService['aiModel']['findFirst']>>
> & {
  provider: NonNullable<
    Awaited<ReturnType<PrismaService['provider']['findFirst']>>
  >;
};

interface Attempt {
  text: string;
  /** Images the model created (image-output models only). */
  images: ChatImage[];
  sources: { url: string; title?: string }[];
  steps: ResearchTrace['steps'];
  inputTokens: number;
  outputTokens: number;
}

const estimateTokens = (s: string) => Math.ceil(s.length / 4);
const stopReason = (sig: AbortSignal) =>
  sig.reason instanceof Error ? sig.reason.message : 'Stopped by a person';
const toStop = (sig: AbortSignal) =>
  sig.reason instanceof RunStopped
    ? sig.reason
    : new RunStopped(stopReason(sig));
const shortError = (e: unknown) =>
  ((e as Error).message ?? 'Unknown error')
    .replace(/^Failed after \d+ attempts\. Last error: /, '')
    .slice(0, 1000);

/**
 * The single path for every model call in AIOS. It resolves the provider, runs the call
 * (falling back to backup models if it fails), and records tokens, cost, latency and errors in ModelCall.
 */
@Injectable()
export class GatewayService {
  private readonly log = new Logger('Gateway');

  constructor(private readonly db: PrismaService) {}

  async generate(req: GenerateRequest) {
    const ids = [
      req.aiModelId,
      ...(req.fallbackModelIds ?? []).filter((id) => id !== req.aiModelId),
    ];
    const found = await this.db.aiModel.findMany({
      where: { id: { in: ids }, organizationId: req.organizationId },
      include: { provider: true },
    });
    const chain = ids
      .map((id) => found.find((m) => m.id === id))
      .filter(
        (m): m is ModelWithProvider => !!m && m.enabled && m.provider.enabled,
      );
    if (!found.some((m) => m.id === req.aiModelId))
      throw new BadRequestException('Model not found');
    if (!chain.length)
      throw new BadRequestException('Model or provider is disabled');
    // Images can only go to models that can see them; skip the rest of the chain for this request.
    if (req.messages.some((m) => m.images?.length)) {
      const seeing = chain.filter(
        (m) =>
          m.supportsVision ||
          m.supportsImageOutput ||
          m.provider.type === 'mock',
      );
      if (!seeing.length)
        throw new BadRequestException(
          "None of this agent's models can read images. Give it a vision model (for example a Gemini Flash model) as its main or backup model.",
        );
      chain.splice(0, chain.length, ...seeing);
    }

    const primary = chain[0];
    if (
      req.webSearch &&
      primary.id === req.aiModelId &&
      !hasBuiltInSearch(primary.provider, primary.modelId) &&
      !req.fallbackModelIds?.length
    )
      throw new BadRequestException(
        'Built-in web search needs a Gemini model or a Groq GPT-OSS model. Pick one on the agent, or turn it off.',
      );

    const pollinationsKey = req.tools?.includes('create_image')
      ? await this.pollinationsKey(req.organizationId)
      : undefined;

    const failures: string[] = [];
    for (const [i, model] of chain.entries()) {
      if (req.abortSignal?.aborted)
        throw new ConflictException(stopReason(req.abortSignal));
      req.onActivity?.(
        `Calling ${model.displayName}${i > 0 ? ' (backup)' : ''}`,
      );
      // Built-in search only on the main model; when it is used, AIOS tools are left out
      // (GPT-OSS invents tool names when it has both). Backup models research with AIOS tools.
      const builtIn =
        i === 0 &&
        !!req.webSearch &&
        hasBuiltInSearch(model.provider, model.modelId);
      const tools = builtIn ? [] : (req.tools ?? []);
      const started = Date.now();
      let attempt: Attempt | undefined;
      let error: string | undefined;
      let stopped = false;
      try {
        // 'minimal' thinking exists only on some Flash models; backups get 'low', which every thinking model accepts.
        const reasoning =
          i > 0 && req.reasoning === 'minimal' ? 'low' : req.reasoning;
        attempt = await this.runOnce(model, req, {
          builtIn,
          tools,
          quickFail: i < chain.length - 1,
          reasoning,
          pollinationsKey,
        });
      } catch (e) {
        error = shortError(e);
        stopped = e instanceof RunStopped;
      }

      const latencyMs = Date.now() - started;
      const costUsd = attempt
        ? (attempt.inputTokens * model.inputPricePerM +
            attempt.outputTokens * model.outputPricePerM) /
          1_000_000
        : 0;
      const call = await this.db.modelCall.create({
        data: {
          organizationId: req.organizationId,
          aiModelId: model.id,
          agentId: req.agentId,
          agentVersionId: req.agentVersionId,
          userId: req.userId,
          source: req.source,
          inputTokens: attempt?.inputTokens ?? 0,
          outputTokens: attempt?.outputTokens ?? 0,
          costUsd,
          latencyMs,
          status: error ? 'error' : 'ok',
          error,
        },
      });

      // A person or a policy limit stopped the run: no backup model, the stop stands.
      if (stopped) throw new ConflictException(error);
      if (attempt) {
        return {
          ...attempt,
          callId: call.id,
          model: model.displayName,
          costUsd,
          latencyMs,
          /** Models that failed before this one answered, with why. */
          fallbacks: failures,
        };
      }
      failures.push(`${model.displayName}: ${error}`);
      if (i < chain.length - 1)
        this.log.warn(
          `${model.modelId} failed, trying ${chain[i + 1].modelId}: ${error!.slice(0, 160)}`,
        );
    }

    throw new BadRequestException(
      chain.length > 1
        ? `All models failed.\n${failures.map((f) => `• ${f}`).join('\n')}`
        : `Model call failed: ${failures[0].split(': ').slice(1).join(': ')}`,
    );
  }

  /** Key of an enabled Pollinations provider on the Models page, used by the create_image tool. */
  private async pollinationsKey(organizationId: string) {
    const p = await this.db.provider.findFirst({
      where: {
        organizationId,
        enabled: true,
        baseUrl: { contains: 'pollinations.ai' },
        apiKeyEnc: { not: null },
      },
    });
    if (!p?.apiKeyEnc) return undefined;
    try {
      return decrypt(p.apiKeyEnc).trim();
    } catch {
      this.log.warn('Could not decrypt the Pollinations key');
      return undefined;
    }
  }

  /**
   * Test commands for the offline Mock model, so tools, approvals and stopping can be tested without a real model:
   * "mock:wait 5" works for 5 seconds (and can be stopped); "mock:call <tool> {json}" calls one of the agent's tools.
   */
  private async mockCommand(
    message: string,
    tools: string[],
    req: GenerateRequest,
    trace: ResearchTrace,
  ) {
    const wait = /mock:wait (\d+)/.exec(message);
    if (wait) {
      const signal = req.abortSignal;
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, Math.min(Number(wait[1]), 120) * 1000);
        signal?.addEventListener(
          'abort',
          () => (clearTimeout(t), reject(toStop(signal))),
          { once: true },
        );
      });
      return `[mock] waited ${wait[1]}s`;
    }
    // The command may sit inside a longer message (workflow steps wrap it), so find it and read its JSON.
    const head = /mock:call (\w+) (?=\{)/.exec(message);
    if (!head) return null;
    const rest = message.slice(head.index + head[0].length);
    let args: unknown;
    for (
      let end = rest.lastIndexOf('}');
      end >= 0 && args === undefined;
      end = rest.lastIndexOf('}', end - 1)
    ) {
      try {
        args = JSON.parse(rest.slice(0, end + 1));
      } catch {
        /* try a shorter slice */
      }
    }
    if (args === undefined) return '[mock] could not read the tool arguments';
    const call = [head[0], head[1]];
    const set: ToolSet = {
      ...buildResearchTools(tools, trace),
      ...(req.actionContext &&
        buildActionTools(tools, { ...req.actionContext, trace })),
      ...(req.knowledgeContext &&
        buildKnowledgeTools(tools, { ...req.knowledgeContext, trace })),
      ...(req.integrationContext &&
        buildIntegrationTools({ ...req.integrationContext, trace })),
    };
    const t = set[call[1]];
    if (!t?.execute)
      return `[mock] tool ${call[1]} is not available to this agent`;
    const out = await t.execute(
      args as never,
      {
        toolCallId: 'mock',
        messages: [],
      } as never,
    );
    return `[mock] ${call[1]} → ${JSON.stringify(out)}`;
  }

  private async runOnce(
    model: ModelWithProvider,
    req: GenerateRequest,
    opts: {
      builtIn: boolean;
      tools: string[];
      quickFail: boolean;
      reasoning?: string | null;
      pollinationsKey?: string;
    },
  ): Promise<Attempt> {
    const trace: ResearchTrace = {
      steps: [],
      sources: new Map(),
      searchResults: new Map(),
    };

    if (model.provider.type === 'mock') {
      // Offline test model: echoes the last user message.
      const last =
        [...req.messages].reverse().find((m) => m.role === 'user')?.content ??
        '';
      if (req.system?.includes(JUDGE_MARK)) {
        const text = mockJudge(last);
        return {
          text,
          images: [],
          sources: [],
          steps: [],
          inputTokens: estimateTokens(last),
          outputTokens: estimateTokens(text),
        };
      }
      const command = await this.mockCommand(last, opts.tools, req, trace);
      if (command)
        return {
          text: command,
          images: [],
          sources: [],
          steps: trace.steps,
          inputTokens: estimateTokens(last),
          outputTokens: estimateTokens(command),
        };
      const text = `[mock] ${req.system ? `(${req.system.slice(0, 40)}…) ` : ''}You said: ${last}`;
      return {
        text: req.messages.some((m) => m.images?.length)
          ? `${text} [with ${req.messages.flatMap((m) => m.images ?? []).length} image(s)]`
          : text,
        images: [],
        sources: [],
        steps: [],
        inputTokens: estimateTokens(
          (req.system ?? '') + req.messages.map((m) => m.content).join(''),
        ),
        outputTokens: estimateTokens(text),
      };
    }

    const started = Date.now();
    // Image models answer with pictures; they don't take part in tool loops.
    const imageOut = model.supportsImageOutput;
    const useTools =
      !imageOut &&
      (opts.builtIn ||
        opts.tools.length > 0 ||
        !!req.integrationContext?.integrations.length);
    // Policy limits stop the run from inside; the kill switch and Stop buttons arrive through req.abortSignal.
    const limitStop = new AbortController();
    const maxCost = req.limits?.maxCostUsd ?? null;
    const maxSteps = Math.max(
      1,
      Math.min(MAX_TOOL_STEPS, req.limits?.maxSteps ?? MAX_TOOL_STEPS),
    );
    let spent = 0;
    const signals = [
      AbortSignal.timeout(CALL_TIMEOUT_MS),
      limitStop.signal,
      ...(req.abortSignal ? [req.abortSignal] : []),
    ];
    const onStepEnd = ({
      toolCalls,
      usage,
    }: {
      toolCalls: { toolName: string }[];
      usage?: { inputTokens?: number; outputTokens?: number };
    }) => {
      spent +=
        ((usage?.inputTokens ?? 0) * model.inputPricePerM +
          (usage?.outputTokens ?? 0) * model.outputPricePerM) /
        1_000_000;
      const names = toolCalls.map((c) => c.toolName).join(', ');
      this.log.log(
        `${model.modelId} step done at ${((Date.now() - started) / 1000).toFixed(1)}s; tools: ${names || 'none (final answer)'}`,
      );
      req.onActivity?.(names ? `Used ${names}` : 'Answer written', true);
      if (maxCost != null && spent >= maxCost)
        limitStop.abort(
          new RunStopped(`Stopped: cost limit of $${maxCost} reached`),
        );
    };
    const toolSet = {
      ...(opts.builtIn && webSearchTools(model.provider, model.modelId)),
      ...buildResearchTools(opts.tools, trace, {
        pollinationsKey: opts.pollinationsKey,
      }),
      ...(req.actionContext &&
        buildActionTools(opts.tools, { ...req.actionContext, trace })),
      ...(req.knowledgeContext &&
        buildKnowledgeTools(opts.tools, { ...req.knowledgeContext, trace })),
      ...(req.integrationContext &&
        buildIntegrationTools({ ...req.integrationContext, trace })),
    };
    let result: Awaited<ReturnType<typeof generateText>>;
    try {
      result = await generateText({
        model: languageModel(model.provider, model.modelId),
        system: req.system,
        messages: toModelMessages(req.messages),
        temperature: req.temperature ?? undefined,
        maxOutputTokens: req.maxOutputTokens ?? undefined,
        abortSignal: AbortSignal.any(signals),
        // Free tiers often return temporary 429/503 errors. With a backup model waiting, retry less and move on sooner.
        maxRetries: opts.quickFail ? 1 : 5,
        // Built-in search reports visited pages only in the raw provider response, which the SDK drops unless asked.
        ...(opts.builtIn && { include: { responseBody: true } }),
        onStepEnd,
        ...(useTools && { tools: toolSet, stopWhen: isStepCount(maxSteps) }),
        ...(model.provider.type === 'google' &&
          (opts.reasoning || imageOut) && {
            providerOptions: {
              google: {
                ...(opts.reasoning &&
                  !imageOut && {
                    thinkingConfig: { thinkingLevel: opts.reasoning },
                  }),
                ...(imageOut && { responseModalities: ['TEXT', 'IMAGE'] }),
              },
            },
          }),
      });
    } catch (e) {
      for (const sig of [limitStop.signal, req.abortSignal])
        if (sig?.aborted) throw toStop(sig);
      throw e;
    }

    let text = result.text;
    // Groq's built-in browser search reports the pages it used only in the raw response ("executed_tools").
    const browsed = groqBrowsedPages(
      result.steps.map((st) => st.response?.body),
    );
    if (browsed.length) {
      this.log.log(
        `${model.modelId} browser search used ${browsed.length} pages`,
      );
      // GPT-OSS cites with internal markers like 【1†L8-L15】 that mean nothing to readers.
      text = text.replace(/\s?【[^】]*】/g, '');
    }
    const images = result.files
      .filter((f) => f.mediaType.startsWith('image/'))
      .map((f) => ({ data: f.uint8Array, mediaType: f.mediaType }))
      .concat(trace.images ?? []);
    if (!text.trim() && !images.length)
      throw new Error('The model returned an empty answer');
    return {
      text,
      images,
      sources: collectSources(trace, [...result.sources, ...browsed], text),
      steps: trace.steps,
      inputTokens: result.usage.inputTokens ?? 0,
      outputTokens: result.usage.outputTokens ?? 0,
    };
  }
}
