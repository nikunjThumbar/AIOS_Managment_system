import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, type AuthContext } from '../common/auth.decorators.js';
import { encrypt } from '../common/crypto.js';
import { hasRole } from '../common/roles.js';

export const TOKEN_PREFIX = 'aios_';
export const MAX_TOKENS_PER_USER = 10;

export const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

/**
 * What a personal token may do: the things a browser extension needs (use agents, give tasks, decide approvals).
 * Everything else (members, providers, settings, data sources, audit log, tokens, passwords) needs a normal sign-in.
 * A stolen token therefore cannot be used to take over the workspace.
 */
export const EXTENSION_ROUTES: [method: string, path: RegExp][] = [
  ['GET', /^\/api\/auth\/me\/?$/],
  ['GET', /^\/api\/agents\/?$/],
  ['GET', /^\/api\/agents\/[^/]+\/?$/],
  ['POST', /^\/api\/agents\/[^/]+\/run\/?$/],
  ['GET', /^\/api\/conversations(\/[^/]+)?\/?$/],
  ['POST', /^\/api\/attachments\/?$/],
  ['GET', /^\/api\/attachments\/[^/]+\/?$/],
  ['GET', /^\/api\/tasks(\/[^/]+)?\/?$/],
  ['POST', /^\/api\/tasks\/?$/],
  ['GET', /^\/api\/approvals\/?$/],
  ['POST', /^\/api\/approvals\/[^/]+\/(approve|reject)\/?$/],
  ['GET', /^\/api\/control\/status\/?$/],
];

export const isExtensionRoute = (method: string, path: string) =>
  EXTENSION_ROUTES.some(([m, re]) => m === method && re.test(path));

class CreateTokenDto {
  @IsString() @MinLength(2) @MaxLength(60) name: string;
  /** Days until it stops working; omitted = no expiry. */
  @IsOptional() @IsInt() @Min(1) @Max(730) expiresInDays?: number;
  /** extension = browser extension; service = public API key for other systems (admins only). */
  @IsOptional() @IsIn(['extension', 'service']) scope?: 'extension' | 'service';
  /** Service keys: the agents this key may run; omitted = all of them. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  agentIds?: string[];
}

const view = (t: {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  allowedAgentIds?: unknown;
}) => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scope: t.scope,
  createdAt: t.createdAt,
  lastUsedAt: t.lastUsedAt,
  expiresAt: t.expiresAt,
  agentIds: Array.isArray(t.allowedAgentIds)
    ? (t.allowedAgentIds as string[])
    : null,
});

/** Every member manages their own tokens. Tokens themselves cannot create or list tokens. */
@Controller('tokens')
export class TokensController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@Auth() auth: AuthContext) {
    const rows = await this.db.apiToken.findMany({
      where: {
        organizationId: auth.organizationId,
        revokedAt: null,
        // Everyone sees their own tokens; admins also see the workspace's service (API) keys.
        OR: [
          { userId: auth.userId },
          ...(hasRole(auth.role, 'ADMIN') ? [{ scope: 'service' }] : []),
        ],
      },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(view);
  }

  /** The token is shown once, here. Only its hash is stored. */
  @Post()
  async create(@Auth() auth: AuthContext, @Body() dto: CreateTokenDto) {
    const service = dto.scope === 'service';
    if (service && !hasRole(auth.role, 'ADMIN'))
      throw new ForbiddenException('Only administrators can create API keys');
    if (!service && dto.agentIds)
      throw new BadRequestException('Choosing agents only applies to API keys');
    const agentIds =
      service && dto.agentIds?.length ? [...new Set(dto.agentIds)] : null;
    if (agentIds) {
      const found = await this.db.agent.count({
        where: { id: { in: agentIds }, organizationId: auth.organizationId },
      });
      if (found !== agentIds.length)
        throw new BadRequestException('One of the chosen agents was not found');
    }
    const active = await this.db.apiToken.count({
      where: { userId: auth.userId, revokedAt: null },
    });
    if (active >= MAX_TOKENS_PER_USER)
      throw new BadRequestException(
        `You already have ${MAX_TOKENS_PER_USER} tokens. Revoke one you no longer use.`,
      );
    const token = `${TOKEN_PREFIX}${service ? 'sk_' : ''}${randomBytes(32).toString('base64url')}`;
    const webhookSecret = service
      ? `whsec_${randomBytes(24).toString('base64url')}`
      : null;
    const row = await this.db.apiToken.create({
      data: {
        userId: auth.userId,
        organizationId: auth.organizationId,
        name: dto.name.trim(),
        scope: dto.scope ?? 'extension',
        allowedAgentIds: agentIds ?? undefined,
        webhookSecretEnc: webhookSecret ? encrypt(webhookSecret) : null,
        tokenHash: hashToken(token),
        prefix: token.slice(0, TOKEN_PREFIX.length + 4),
        expiresAt: dto.expiresInDays
          ? new Date(Date.now() + dto.expiresInDays * 86_400_000)
          : null,
      },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'auth.token_created',
      entityType: 'api_token',
      entityId: row.id,
      meta: {
        name: row.name,
        expires: row.expiresAt,
        scope: row.scope,
        agents: agentIds,
      },
    });
    // Shown once: the key itself, and (service keys) the secret that signs webhooks.
    return { ...view(row), token, ...(webhookSecret && { webhookSecret }) };
  }

  @Delete(':id')
  async revoke(@Auth() auth: AuthContext, @Param('id') id: string) {
    const t = await this.db.apiToken.findFirst({
      where: {
        id,
        organizationId: auth.organizationId,
        revokedAt: null,
        OR: [
          { userId: auth.userId },
          ...(hasRole(auth.role, 'ADMIN') ? [{ scope: 'service' }] : []),
        ],
      },
    });
    if (!t) throw new NotFoundException('Token not found');
    await this.db.apiToken.update({
      where: { id },
      data: { revokedAt: new Date() },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'auth.token_revoked',
      entityType: 'api_token',
      entityId: id,
      meta: { name: t.name },
    });
    return { ok: true };
  }
}
