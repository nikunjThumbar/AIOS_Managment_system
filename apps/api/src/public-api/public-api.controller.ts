import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Headers,
  HttpException,
  Logger,
  NotFoundException,
  OnModuleInit,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  IsBoolean,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { Response } from 'express';
import { AgentRunnerService } from '../agents/agent-runner.service.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { decrypt } from '../common/crypto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { checkCallbackUrl, deliverWebhook } from './webhook.js';

/** Runs one key may have going at once. */
const MAX_ACTIVE_PER_KEY = 5;
const MAX_METADATA_BYTES = 2_000;

export interface ApiKeyInfo {
  id: string;
  allowedAgentIds: string[] | null;
  webhookSecretEnc: string | null;
}

class RunDto {
  @IsString() @MinLength(1) @MaxLength(20_000) message: string;
  /** Answer later: returns at once and the result is fetched with GET /v1/runs/:id or pushed to callbackUrl. */
  @IsOptional() @IsBoolean() async?: boolean;
  /** Where to POST the result (https, public address). Implies async. */
  @IsOptional()
  @IsUrl({
    require_protocol: true,
    protocols: ['http', 'https'],
    require_tld: false,
  })
  @MaxLength(2_000)
  callbackUrl?: string;
  /** Anything you want back unchanged (for example your own record id). Up to 2 KB. */
  @IsOptional() @IsObject() metadata?: Record<string, unknown>;
}

const view = (r: {
  id: string;
  agentId: string;
  status: string;
  output: string | null;
  error: string | null;
  model: string | null;
  costUsd: number;
  latencyMs: number | null;
  metadata: unknown;
  callbackUrl: string | null;
  callbackStatus: string | null;
  callbackAttempts: number;
  callbackError: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}) => ({
  id: r.id,
  agentId: r.agentId,
  status: r.status,
  output: r.output,
  error: r.error,
  model: r.model,
  costUsd: r.costUsd,
  latencyMs: r.latencyMs,
  metadata: r.metadata ?? null,
  callback: r.callbackUrl
    ? {
        url: r.callbackUrl,
        status: r.callbackStatus,
        attempts: r.callbackAttempts,
        error: r.callbackError,
      }
    : null,
  createdAt: r.createdAt,
  finishedAt: r.finishedAt,
});

/**
 * The public API: other systems start agents with an API key (Authorization: Bearer aios_sk_…).
 * Keys can only reach these /v1 routes, can be limited to chosen agents, and are rate limited.
 */
@Controller('v1')
export class PublicApiController implements OnModuleInit {
  private readonly log = new Logger('PublicApi');

  constructor(
    private readonly db: PrismaService,
    private readonly runner: AgentRunnerService,
  ) {}

  /** A restart interrupts runs that were going; say so instead of leaving them "running" forever. */
  async onModuleInit() {
    await this.db.apiRun.updateMany({
      where: { status: { in: ['queued', 'running'] } },
      data: {
        status: 'failed',
        error: 'AIOS restarted while this was running',
        finishedAt: new Date(),
      },
    });
  }

  private key(req: { apiKey?: ApiKeyInfo }): ApiKeyInfo {
    if (!req.apiKey)
      throw new BadRequestException(
        'This endpoint needs an API key. Create one under Settings → API keys.',
      );
    return req.apiKey;
  }

  @Get('agents')
  @MinRole('OPERATOR')
  async agents(@Auth() auth: AuthContext, @Req() req: { apiKey?: ApiKeyInfo }) {
    const key = this.key(req);
    const agents = await this.db.agent.findMany({
      where: {
        organizationId: auth.organizationId,
        status: 'ACTIVE',
        ...(key.allowedAgentIds && { id: { in: key.allowedAgentIds } }),
      },
      select: { id: true, name: true, role: true, description: true },
      orderBy: { name: 'asc' },
    });
    return { agents };
  }

  @Post('agents/:id/run')
  @MinRole('OPERATOR')
  async run(
    @Auth() auth: AuthContext,
    @Req() req: { apiKey?: ApiKeyInfo },
    @Res({ passthrough: true }) res: Response,
    @Param('id') agentId: string,
    @Body() dto: RunDto,
    @Headers('idempotency-key') idem?: string,
  ) {
    const key = this.key(req);
    if (idem !== undefined && (idem.length < 1 || idem.length > 100))
      throw new BadRequestException('Idempotency-Key must be 1-100 characters');
    if (
      dto.metadata &&
      Buffer.byteLength(JSON.stringify(dto.metadata)) > MAX_METADATA_BYTES
    )
      throw new BadRequestException(
        `metadata is limited to ${MAX_METADATA_BYTES} bytes`,
      );

    // The same Idempotency-Key returns the run already created instead of starting another.
    if (idem) {
      const existing = await this.db.apiRun.findUnique({
        where: {
          tokenId_idempotencyKey: { tokenId: key.id, idempotencyKey: idem },
        },
      });
      if (existing) {
        res.status(
          existing.status === 'completed' || existing.status === 'failed'
            ? 200
            : 202,
        );
        return view(existing);
      }
    }

    // Unknown agent and agent outside this key's list look the same, so a key cannot probe for agents.
    const agent = await this.db.agent.findFirst({
      where: {
        id: agentId,
        organizationId: auth.organizationId,
        ...(key.allowedAgentIds && { id: { in: key.allowedAgentIds } }),
      },
      select: { id: true, status: true },
    });
    if (!agent || agent.id !== agentId)
      throw new NotFoundException('Agent not found');
    if (agent.status === 'PAUSED' || agent.status === 'RETIRED')
      throw new ConflictException(`Agent is ${agent.status.toLowerCase()}`);
    if (dto.callbackUrl) {
      try {
        await checkCallbackUrl(dto.callbackUrl);
      } catch (e) {
        throw new BadRequestException(
          `callbackUrl is not allowed: ${(e as Error).message}`,
        );
      }
      if (!key.webhookSecretEnc)
        throw new BadRequestException(
          'This key has no webhook secret. Create a new key to use callbacks.',
        );
    }
    const active = await this.db.apiRun.count({
      where: { tokenId: key.id, status: { in: ['queued', 'running'] } },
    });
    if (active >= MAX_ACTIVE_PER_KEY)
      throw new HttpException(
        {
          statusCode: 429,
          message: `This key already has ${MAX_ACTIVE_PER_KEY} runs in progress. Wait for one to finish.`,
        },
        429,
      );

    let row;
    try {
      row = await this.db.apiRun.create({
        data: {
          organizationId: auth.organizationId,
          tokenId: key.id,
          agentId,
          status: 'queued',
          message: dto.message,
          metadata: (dto.metadata as object | undefined) ?? undefined,
          idempotencyKey: idem,
          callbackUrl: dto.callbackUrl ?? null,
          callbackStatus: dto.callbackUrl ? 'pending' : null,
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002')
        throw new ConflictException(
          'A run with this Idempotency-Key is being created. Try again.',
        );
      throw e;
    }

    const work = this.execute(row.id, auth, key);
    if (dto.async || dto.callbackUrl) {
      void work;
      res.status(202);
      return view(row);
    }
    return view(await work);
  }

  @Get('runs/:id')
  @MinRole('OPERATOR')
  async getRun(
    @Auth() auth: AuthContext,
    @Req() req: { apiKey?: ApiKeyInfo },
    @Param('id') id: string,
  ) {
    const r = await this.db.apiRun.findFirst({
      where: {
        id,
        organizationId: auth.organizationId,
        tokenId: this.key(req).id,
      },
    });
    if (!r) throw new NotFoundException('Run not found');
    return view(r);
  }

  @Get('runs')
  @MinRole('OPERATOR')
  async runs(
    @Auth() auth: AuthContext,
    @Req() req: { apiKey?: ApiKeyInfo },
    @Query('limit') limit = '20',
  ) {
    const take = Math.min(Math.max(Math.round(Number(limit)) || 20, 1), 100);
    const rows = await this.db.apiRun.findMany({
      where: { organizationId: auth.organizationId, tokenId: this.key(req).id },
      orderBy: { createdAt: 'desc' },
      take,
    });
    return { runs: rows.map(view) };
  }

  /** Runs the agent, stores the outcome, then pushes the webhook if one was asked for. Never throws. */
  private async execute(runId: string, auth: AuthContext, key: ApiKeyInfo) {
    const row = await this.db.apiRun.update({
      where: { id: runId },
      data: { status: 'running' },
    });
    let done;
    try {
      const out = await this.runner.run({
        organizationId: auth.organizationId,
        userId: auth.userId,
        agentId: row.agentId,
        message: row.message,
        saveConversation: false,
        source: 'api',
      });
      done = await this.db.apiRun.update({
        where: { id: runId },
        data: {
          status: 'completed',
          output: out.text,
          model: out.model,
          costUsd: out.costUsd ?? 0,
          latencyMs: out.latencyMs ?? null,
          finishedAt: new Date(),
        },
      });
    } catch (e) {
      const known = e instanceof HttpException;
      if (!known)
        this.log.error(`API run ${runId} failed: ${(e as Error).message}`);
      done = await this.db.apiRun.update({
        where: { id: runId },
        data: {
          status: 'failed',
          error: known
            ? e.message.slice(0, 500)
            : 'The agent could not finish this run.',
          finishedAt: new Date(),
        },
      });
    }
    if (done.callbackUrl && key.webhookSecretEnc) {
      const result = await deliverWebhook(
        done.callbackUrl,
        decrypt(key.webhookSecretEnc),
        done.status === 'completed' ? 'run.completed' : 'run.failed',
        view(done),
      );
      done = await this.db.apiRun.update({
        where: { id: runId },
        data: {
          callbackStatus: result.ok ? 'delivered' : 'failed',
          callbackAttempts: result.attempts,
          callbackError: result.error ?? null,
        },
      });
    }
    return done;
  }

  /** Waits for background runs (tests and shutdown). */
  async idle() {
    while (
      (await this.db.apiRun.count({
        where: { status: { in: ['queued', 'running'] } },
      })) ||
      (await this.db.apiRun.count({
        where: {
          callbackStatus: 'pending',
          status: { in: ['completed', 'failed'] },
        },
      }))
    )
      await new Promise((r) => setTimeout(r, 25));
  }
}
