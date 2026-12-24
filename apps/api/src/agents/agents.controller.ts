import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { AgentRunnerService } from './agent-runner.service.js';
import { SPECIALISTS } from './specialists.js';
import { ALL_TOOL_NAMES } from '../tools/action-tools.js';

/** An agent can use at most this many integrations (each MCP tool is one more tool for the model). */
const MAX_INTEGRATIONS_PER_AGENT = 5;
import { RunRegistry } from '../control/runs.js';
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
  @IsOptional() @IsIn(['minimal', 'low', 'medium', 'high']) reasoning?:
    'minimal' | 'low' | 'medium' | 'high';
  @IsOptional()
  @IsArray()
  @IsIn(ALL_TOOL_NAMES, { each: true })
  tools?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  fallbackModelIds?: string[];
  @IsOptional() @IsString() changeNote?: string;
  // Policy limits; null = no limit.
  @IsOptional() @IsNumber() @Min(0.0001) maxCostUsd?: number | null;
  @IsOptional() @IsInt() @Min(1) @Max(8) maxSteps?: number | null;
  @IsOptional() @IsInt() @Min(5) @Max(600) maxRuntimeSec?: number | null;
  // Policies. Empty list = no restriction.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  allowedEmailDomains?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  allowedApiHosts?: string[];
  @IsOptional() @IsBoolean() approveAllActions?: boolean;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  dataSourceIds?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  knowledgeCollectionIds?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_INTEGRATIONS_PER_AGENT)
  @IsString({ each: true })
  integrationIds?: string[];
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
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsString({ each: true })
  attachmentIds?: string[]; // images sent with the message
  @IsOptional() @IsString() versionId?: string; // test an older version
}

class SpecialistTeamDto {
  @IsString() aiModelId: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsString({ each: true })
  fallbackModelIds?: string[];
}

@Controller('agents')
export class AgentsController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly runner: AgentRunnerService,
    private readonly runs: RunRegistry,
  ) {}

  private async agent(auth: AuthContext, id: string) {
    const a = await this.db.agent.findFirst({
      where: { id, organizationId: auth.organizationId },
    });
    if (!a) throw new NotFoundException('Agent not found');
    return a;
  }

  private async assertModel(
    auth: AuthContext,
    aiModelId: string,
    webSearch?: boolean,
  ) {
    const m = await this.db.aiModel.findFirst({
      where: { id: aiModelId, organizationId: auth.organizationId },
      include: { provider: true },
    });
    if (!m) throw new BadRequestException('Unknown model');
    if (webSearch && !hasBuiltInSearch(m.provider, m.modelId))
      throw new BadRequestException(
        'Built-in web search works with Gemini models and Groq GPT-OSS models. Pick one of those or turn it off.',
      );
  }

  private log(
    auth: AuthContext,
    action: string,
    id: string,
    meta?: Record<string, unknown>,
  ) {
    return this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action,
      entityType: 'agent',
      entityId: id,
      meta,
    });
  }

  @Get()
  async list(@Auth() auth: AuthContext) {
    const agents = await this.db.agent.findMany({
      where: { organizationId: auth.organizationId },
      orderBy: { updatedAt: 'desc' },
    });
    const versions = await this.db.agentVersion.findMany({
      where: {
        id: { in: agents.map((a) => a.currentVersionId!).filter(Boolean) },
      },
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
    await this.assertModel(
      auth,
      dto.aiModelId,
      dto.webSearch && !dto.fallbackModelIds?.length,
    );
    for (const id of dto.fallbackModelIds ?? [])
      await this.assertModel(auth, id);
    const { name, role, description, ...config } = dto;
    const agent = await this.db.$transaction(async (tx) => {
      const a = await tx.agent.create({
        data: {
          organizationId: auth.organizationId,
          name,
          role,
          description,
          createdById: auth.userId,
        },
      });
      const v = await tx.agentVersion.create({
        data: {
          ...config,
          changeNote: config.changeNote || 'Initial version',
          agentId: a.id,
          version: 1,
          createdById: auth.userId,
        },
      });
      return tx.agent.update({
        where: { id: a.id },
        data: { currentVersionId: v.id },
      });
    });
    await this.log(auth, 'agent.created', agent.id, { name });
    return agent;
  }

  /** Creates the starter team of specialist agents (skips names that already exist) as Active agents. */
  @Post('specialist-team')
  @MinRole('OPERATOR')
  async addSpecialistTeam(
    @Auth() auth: AuthContext,
    @Body() dto: SpecialistTeamDto,
  ) {
    await this.assertModel(auth, dto.aiModelId);
    for (const id of dto.fallbackModelIds ?? [])
      await this.assertModel(auth, id);
    const existing = new Set(
      (
        await this.db.agent.findMany({
          where: { organizationId: auth.organizationId },
          select: { name: true },
        })
      ).map((a) => a.name.toLowerCase()),
    );
    const created: string[] = [];
    for (const sp of SPECIALISTS) {
      if (existing.has(sp.name.toLowerCase())) continue;
      await this.db.$transaction(async (tx) => {
        const a = await tx.agent.create({
          data: {
            organizationId: auth.organizationId,
            name: sp.name,
            role: sp.role,
            description: sp.description,
            status: 'ACTIVE',
            createdById: auth.userId,
          },
        });
        const v = await tx.agentVersion.create({
          data: {
            agentId: a.id,
            version: 1,
            instructions: sp.instructions,
            aiModelId: dto.aiModelId,
            fallbackModelIds: dto.fallbackModelIds ?? [],
            tools: sp.tools ?? [],
            changeNote: 'Specialist team starter',
            createdById: auth.userId,
          },
        });
        await tx.agent.update({
          where: { id: a.id },
          data: { currentVersionId: v.id },
        });
      });
      created.push(sp.name);
    }
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'agent.specialist_team_added',
      entityType: 'agent',
      entityId: '-',
      meta: { created },
    });
    return { created, skipped: SPECIALISTS.length - created.length };
  }

  @Patch(':id')
  @MinRole('OPERATOR')
  async update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateAgentDto,
  ) {
    await this.agent(auth, id);
    const a = await this.db.agent.update({ where: { id }, data: dto });
    await this.log(auth, 'agent.updated', id, { fields: Object.keys(dto) });
    return a;
  }

  /** Saves a new configuration as the next version and makes it current. */
  @Post(':id/versions')
  @MinRole('OPERATOR')
  async newVersion(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: VersionConfigDto,
  ) {
    const a = await this.agent(auth, id);
    if (a.status === 'RETIRED')
      throw new ConflictException('Retired agents cannot change');
    await this.assertModel(
      auth,
      dto.aiModelId,
      dto.webSearch && !dto.fallbackModelIds?.length,
    );
    for (const id of dto.fallbackModelIds ?? [])
      await this.assertModel(auth, id);
    const last = await this.db.agentVersion.findFirst({
      where: { agentId: id },
      orderBy: { version: 'desc' },
    });
    const v = await this.db.agentVersion.create({
      data: {
        ...dto,
        agentId: id,
        version: (last?.version ?? 0) + 1,
        createdById: auth.userId,
      },
    });
    await this.db.agent.update({
      where: { id },
      data: { currentVersionId: v.id },
    });
    await this.log(auth, 'agent.version_created', id, { version: v.version });
    return v;
  }

  /** Rollback: make an earlier version current again. */
  @Post(':id/versions/:versionId/activate')
  @MinRole('OPERATOR')
  async activateVersion(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
  ) {
    const a = await this.agent(auth, id);
    if (a.status === 'RETIRED')
      throw new ConflictException('Retired agents cannot change');
    const v = await this.db.agentVersion.findFirst({
      where: { id: versionId, agentId: id },
    });
    if (!v) throw new NotFoundException('Version not found');
    await this.db.agent.update({
      where: { id },
      data: { currentVersionId: v.id },
    });
    await this.log(auth, 'agent.version_activated', id, { version: v.version });
    return { ok: true };
  }

  @Post(':id/status')
  @MinRole('OPERATOR')
  async setStatus(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: StatusDto,
  ) {
    const a = await this.agent(auth, id);
    if (!TRANSITIONS[a.status as AgentStatus].includes(dto.status))
      throw new ConflictException(
        `Cannot move an agent from ${a.status} to ${dto.status}`,
      );
    const updated = await this.db.agent.update({
      where: { id },
      data: { status: dto.status },
    });
    // Pausing or retiring also stops whatever the agent is doing right now.
    if (dto.status === 'PAUSED' || dto.status === 'RETIRED')
      this.runs.stopAgent(
        auth.organizationId,
        id,
        `Agent ${dto.status.toLowerCase()} by a person`,
      );
    await this.log(auth, 'agent.status_changed', id, {
      from: a.status,
      to: dto.status,
    });
    return updated;
  }

  /**
   * Playground run. Paused and retired agents do not run.
   * The exchange is saved to a conversation only after the model answers, so a failed call leaves no half-saved turn.
   */
  @Post(':id/run')
  @MinRole('OPERATOR')
  run(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: RunDto) {
    return this.runner.run({
      organizationId: auth.organizationId,
      userId: auth.userId,
      agentId: id,
      message: dto.message,
      conversationId: dto.conversationId,
      versionId: dto.versionId,
      attachmentIds: dto.attachmentIds,
      source: 'playground',
    });
  }
}
