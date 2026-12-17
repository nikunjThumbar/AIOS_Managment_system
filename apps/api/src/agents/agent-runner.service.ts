import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { GatewayService, type GenerateRequest } from '../models/gateway.service.js';

/** Most recent messages sent to the model as context. */
const HISTORY_LIMIT = 40;

export interface RunAgentInput {
  organizationId: string;
  userId: string;
  agentId: string;
  message: string;
  /** Continue a saved chat; omitted = start a new one. */
  conversationId?: string;
  /** Test an older version. */
  versionId?: string;
  /** Use this model first (e.g. picked by the task router); the agent's own models become backups. */
  preferredModelId?: string;
  /** Save the exchange as a chat (default). Workflow steps keep their output on the run instead. */
  saveConversation?: boolean;
  source: GenerateRequest['source'];
}

/**
 * Runs an agent once: builds its system prompt from the current version, adds chat history,
 * calls the gateway (with fallbacks), and saves the exchange to a conversation.
 * Shared by the chat playground and by tasks.
 */
@Injectable()
export class AgentRunnerService {
  constructor(
    private readonly db: PrismaService,
    private readonly gateway: GatewayService,
  ) {}

  async run(input: RunAgentInput) {
    const { organizationId, userId, agentId } = input;
    const a = await this.db.agent.findFirst({ where: { id: agentId, organizationId } });
    if (!a) throw new NotFoundException('Agent not found');
    if (a.status === 'PAUSED' || a.status === 'RETIRED') throw new ConflictException(`Agent is ${a.status.toLowerCase()}`);
    const v = await this.db.agentVersion.findFirst({ where: { id: input.versionId ?? a.currentVersionId ?? '', agentId } });
    if (!v) throw new NotFoundException('Version not found');

    let history: { role: 'user' | 'assistant'; content: string }[] = [];
    if (input.conversationId) {
      const convo = await this.db.conversation.findFirst({ where: { id: input.conversationId, agentId, userId, organizationId } });
      if (!convo) throw new NotFoundException('Conversation not found');
      const past = await this.db.conversationMessage.findMany({
        where: { conversationId: convo.id },
        orderBy: { createdAt: 'desc' },
        take: HISTORY_LIMIT,
        select: { role: true, content: true },
      });
      history = past.reverse() as typeof history;
    }

    const tools = Array.isArray(v.tools) ? (v.tools as string[]) : [];
    const ownFallbacks = Array.isArray(v.fallbackModelIds) ? (v.fallbackModelIds as string[]) : [];
    // A preferred model (from the task router) goes first; the agent's configured models follow as backups.
    const chain = [...new Set([input.preferredModelId ?? v.aiModelId, v.aiModelId, ...ownFallbacks])];

    const result = await this.gateway.generate({
      organizationId,
      aiModelId: chain[0],
      fallbackModelIds: chain.slice(1),
      system:
        `You are ${a.name}, ${a.role}. Today's date is ${new Date().toISOString().slice(0, 10)}.` +
        (v.webSearch || tools.length
          ? ' You can research the web with your tools: for anything current or factual, search first, read the best sources, ' +
            'then answer and cite the sources you used. End with a "Sources" list giving the full URL of each source. ' +
            'Never invent sources, URLs or statistics.'
          : '') +
        `\n\n${v.instructions}`,
      messages: [...history, { role: 'user', content: input.message }],
      temperature: v.temperature,
      maxOutputTokens: v.maxOutputTokens,
      // Built-in search belongs to the agent's own main model; skip it when the router swapped in another model.
      webSearch: v.webSearch && chain[0] === v.aiModelId,
      reasoning: v.reasoning,
      tools,
      agentId: a.id,
      agentVersionId: v.id,
      userId,
      source: input.source,
    });

    const meta = {
      model: result.model, version: v.version, inputTokens: result.inputTokens,
      outputTokens: result.outputTokens, costUsd: result.costUsd, latencyMs: result.latencyMs,
      sources: result.sources, steps: result.steps, fallbacks: result.fallbacks,
    };
    if (input.saveConversation === false) return { ...result, version: v.version, conversationId: null, meta, agentName: a.name };

    const conversationId = await this.db.$transaction(async (tx) => {
      const convoId =
        input.conversationId ??
        (await tx.conversation.create({
          data: { organizationId, agentId, userId, title: input.message.replace(/\s+/g, ' ').trim().slice(0, 80) },
        })).id;
      await tx.conversationMessage.create({ data: { conversationId: convoId, role: 'user', content: input.message } });
      // +1 ms keeps the reply ordered after the question even on coarse clocks.
      await tx.conversationMessage.create({
        data: { conversationId: convoId, role: 'assistant', content: result.text, meta: meta as object, createdAt: new Date(Date.now() + 1) },
      });
      await tx.conversation.update({ where: { id: convoId }, data: { updatedAt: new Date() } });
      return convoId;
    });

    return { ...result, version: v.version, conversationId, meta, agentName: a.name };
  }
}
