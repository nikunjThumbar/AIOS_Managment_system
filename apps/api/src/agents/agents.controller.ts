import { BadRequestException, Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { GatewayService } from '../models/gateway.service.js';
import { TOOL_NAMES } from '../tools/research-tools.js';
import { hasBuiltInSearch } from '../models/provider-adapters.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';

export const AGENT_STATUSES = ['DRAFT', 'ACTIVE', 'PAUSED', 'RETIRED'] as const;
type AgentStatus = (typeof AGENT_STATUSES)[number];

/** Allowed lifecycle moves. RETIRED is final. */
const TRANSITIONS: Record<AgentStatus, AgentStatus[]> = {
  DRAFT: ['ACTIVE', 'RETIRED'],
  ACTIVE: ['PAUSED', 'RETIRED'],
  PAUSED: ['ACTIVE', 'RETIRED'],
  RETIRED: [],
};

class VersionConfigDto {
  @IsString() @MinLength(1) instructions: string;
  @IsString() aiModelId: string;
  @IsOptional() @IsNumber() @Min(0) @Max(2) temperature?: number;
  @IsOptional() @IsInt() @Min(1) maxOutputTokens?: number;
  @IsOptional() @IsBoolean() webSearch?: boolean;
  @IsOptional() @IsIn(['minimal', 'low', 'medium', 'high']) reasoning?: 'minimal' | 'low' | 'medium' | 'high';
  @IsOptional() @IsArray() @IsIn(TOOL_NAMES, { each: true }) tools?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(3) @IsString({ each: true }) fallbackModelIds?: string[];
  @IsOptional() @IsString() changeNote?: string;
}

class CreateAgentDto extends VersionConfigDto {
  @IsString() @MinLength(2) name: string;
  @IsString() @MinLength(2) role: string;
  @IsOptional() @IsString() description?: string;
}

class UpdateAgentDto {
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsString() @MinLength(2) role?: string;
  @IsOptional() @IsString() description?: string;
}

class StatusDto {
  @IsIn(AGENT_STATUSES) status: AgentStatus;
}

class RunDto {
  @IsString() @MinLength(1) @MaxLength(20_000) message: string;
  @IsOptional() @IsString() conversationId?: string; // continue a saved chat; omitted = start a new one
  @IsOptional() @IsString() versionId?: string; // test an older version
}

/** Most recent messages sent to the model as context. */
const HISTORY_LIMIT = 40;

@Controller('agents')
export class AgentsController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly gateway: GatewayService,
  ) {}

  private async agent(auth: AuthContext, id: string) {
    const a = await this.db.agent.findFirst({ where: { id, organizationId: auth.organizationId } });
    if (!a) throw new NotFoundException('Agent not found');
    return a;
  }

  private async assertModel(auth: AuthContext, aiModelId: string, webSearch?: boolean) {
    const m = await this.db.aiModel.findFirst({
      where: { id: aiModelId, organizationId: auth.organizationId },
      include: { provider: true },
    });
    if (!m) throw new BadRequestException('Unknown model');
    if (webSearch && !hasBuiltInSearch(m.provider, m.modelId))
      throw new BadRequestException('Built-in web search works with Gemini models and Groq GPT-OSS models. Pick one of those or turn it off.');
  }

  private log(auth: AuthContext, action: string, id: string, meta?: Record<string, unknown>) {
    return this.audit.log({ organizationId: auth.organizationId, actorType: 'USER', actorId: auth.userId, action, entityType: 'agent', entityId: id, meta });
  }

  @Get()
  async list(@Auth() auth: AuthContext) {
    const agents = await this.db.agent.findMany({
      where: { organizationId: auth.organizationId },
      orderBy: { updatedAt: 'desc' },
    });
    const versions = await this.db.agentVersion.findMany({
      where: { id: { in: agents.map((a) => a.currentVersionId!).filter(Boolean) } },
      include: { aiModel: { select: { displayName: true } } },
    });
    const byId = new Map(versions.map((v) => [v.id, v]));
    return agents.map((a) => {
      const v = byId.get(a.currentVersionId ?? '');
      return { ...a, version: v?.version, model: v?.aiModel.displayName };
    });
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string) {
    const a = await this.agent(auth, id);
    const versions = await this.db.agentVersion.findMany({
      where: { agentId: id },
      include: { aiModel: { select: { id: true, displayName: true } } },
      orderBy: { version: 'desc' },
    });
    return { ...a, versions };
  }

  @Post()
  @MinRole('OPERATOR')
  async create(@Auth() auth: AuthContext, @Body() dto: CreateAgentDto) {
    await this.assertModel(auth, dto.aiModelId, dto.webSearch && !dto.fallbackModelIds?.length);
    for (const id of dto.fallbackModelIds ?? []) await this.assertModel(auth, id);
    const { name, role, description, ...config } = dto;
    const agent = await this.db.$transaction(async (tx) => {
      const a = await tx.agent.create({
        data: { organizationId: auth.organizationId, name, role, description, createdById: auth.userId },
      });
      const v = await tx.agentVersion.create({
        data: { ...config, changeNote: config.changeNote || 'Initial version', agentId: a.id, version: 1, createdById: auth.userId },
      });
      return tx.agent.update({ where: { id: a.id }, data: { currentVersionId: v.id } });
    });
    await this.log(auth, 'agent.created', agent.id, { name });
    return agent;
  }

  @Patch(':id')
  @MinRole('OPERATOR')
  async update(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: UpdateAgentDto) {
    await this.agent(auth, id);
    const a = await this.db.agent.update({ where: { id }, data: dto });
    await this.log(auth, 'agent.updated', id, { fields: Object.keys(dto) });
    return a;
  }

  /** Saves a new configuration as the next version and makes it current. */
  @Post(':id/versions')
  @MinRole('OPERATOR')
  async newVersion(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: VersionConfigDto) {
    const a = await this.agent(auth, id);
    if (a.status === 'RETIRED') throw new ConflictException('Retired agents cannot change');
    await this.assertModel(auth, dto.aiModelId, dto.webSearch && !dto.fallbackModelIds?.length);
    for (const id of dto.fallbackModelIds ?? []) await this.assertModel(auth, id);
    const last = await this.db.agentVersion.findFirst({ where: { agentId: id }, orderBy: { version: 'desc' } });
    const v = await this.db.agentVersion.create({
      data: { ...dto, agentId: id, version: (last?.version ?? 0) + 1, createdById: auth.userId },
    });
    await this.db.agent.update({ where: { id }, data: { currentVersionId: v.id } });
    await this.log(auth, 'agent.version_created', id, { version: v.version });
    return v;
  }

  /** Rollback: make an earlier version current again. */
  @Post(':id/versions/:versionId/activate')
  @MinRole('OPERATOR')
  async activateVersion(@Auth() auth: AuthContext, @Param('id') id: string, @Param('versionId') versionId: string) {
    const a = await this.agent(auth, id);
    if (a.status === 'RETIRED') throw new ConflictException('Retired agents cannot change');
    const v = await this.db.agentVersion.findFirst({ where: { id: versionId, agentId: id } });
    if (!v) throw new NotFoundException('Version not found');
    await this.db.agent.update({ where: { id }, data: { currentVersionId: v.id } });
    await this.log(auth, 'agent.version_activated', id, { version: v.version });
    return { ok: true };
  }

  @Post(':id/status')
  @MinRole('OPERATOR')
  async setStatus(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: StatusDto) {
    const a = await this.agent(auth, id);
    if (!TRANSITIONS[a.status as AgentStatus].includes(dto.status))
      throw new ConflictException(`Cannot move an agent from ${a.status} to ${dto.status}`);
    const updated = await this.db.agent.update({ where: { id }, data: { status: dto.status } });
    await this.log(auth, 'agent.status_changed', id, { from: a.status, to: dto.status });
    return updated;
  }

  /**
   * Playground run. Paused and retired agents do not run.
   * The exchange is saved to a conversation only after the model answers, so a failed call leaves no half-saved turn.
   */
  @Post(':id/run')
  @MinRole('OPERATOR')
  async run(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: RunDto) {
    const a = await this.agent(auth, id);
    if (a.status === 'PAUSED' || a.status === 'RETIRED') throw new ConflictException(`Agent is ${a.status.toLowerCase()}`);
    const v = await this.db.agentVersion.findFirst({ where: { id: dto.versionId ?? a.currentVersionId ?? '', agentId: id } });
    if (!v) throw new NotFoundException('Version not found');

    let history: { role: 'user' | 'assistant'; content: string }[] = [];
    if (dto.conversationId) {
      const convo = await this.db.conversation.findFirst({
        where: { id: dto.conversationId, agentId: id, userId: auth.userId, organizationId: auth.organizationId },
      });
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
    const result = await this.gateway.generate({
      organizationId: auth.organizationId,
      aiModelId: v.aiModelId,
      system:
        `You are ${a.name}, ${a.role}. Today's date is ${new Date().toISOString().slice(0, 10)}.` +
        (v.webSearch || tools.length
          ? ' You can research the web with your tools: for anything current or factual, search first, read the best sources, ' +
            'then answer and cite the sources you used. End with a "Sources" list giving the full URL of each source. ' +
            'Never invent sources, URLs or statistics.'
          : '') +
        `\n\n${v.instructions}`,
      messages: [...history, { role: 'user', content: dto.message }],
      temperature: v.temperature,
      maxOutputTokens: v.maxOutputTokens,
      webSearch: v.webSearch,
      reasoning: v.reasoning,
      tools,
      fallbackModelIds: Array.isArray(v.fallbackModelIds) ? (v.fallbackModelIds as string[]) : [],
      agentId: a.id,
      agentVersionId: v.id,
      userId: auth.userId,
      source: 'playground',
    });

    const meta = {
      model: result.model, version: v.version, inputTokens: result.inputTokens,
      outputTokens: result.outputTokens, costUsd: result.costUsd, latencyMs: result.latencyMs,
      sources: result.sources,
      steps: result.steps,
      fallbacks: result.fallbacks,
    };
    const conversationId = await this.db.$transaction(async (tx) => {
      const convoId =
        dto.conversationId ??
        (await tx.conversation.create({
          data: {
            organizationId: auth.organizationId, agentId: id, userId: auth.userId,
            title: dto.message.replace(/\s+/g, ' ').trim().slice(0, 80),
          },
        })).id;
      await tx.conversationMessage.create({ data: { conversationId: convoId, role: 'user', content: dto.message } });
      // +1 ms keeps the reply ordered after the question even on coarse clocks.
      await tx.conversationMessage.create({
        data: { conversationId: convoId, role: 'assistant', content: result.text, meta: meta as object, createdAt: new Date(Date.now() + 1) },
      });
      await tx.conversation.update({ where: { id: convoId }, data: { updatedAt: new Date() } });
      return convoId;
    });

    return { ...result, version: v.version, conversationId };
  }
}
