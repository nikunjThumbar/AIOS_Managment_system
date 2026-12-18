import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUrl, Min, MinLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { encrypt } from '../common/crypto.js';
import { guessImageCapabilities, listProviderModels, PROVIDER_TYPES, type ProviderType } from './provider-adapters.js';
import { GatewayService } from './gateway.service.js';

class ProviderDto {
  @IsString() @MinLength(2) name: string;
  @IsIn(PROVIDER_TYPES) type: ProviderType;
  @IsOptional() @IsUrl({ require_tld: false }) baseUrl?: string;
  @IsOptional() @IsString() apiKey?: string;
}

class UpdateProviderDto {
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsUrl({ require_tld: false }) baseUrl?: string;
  @IsOptional() @IsString() apiKey?: string; // empty string clears the key
  @IsOptional() @IsBoolean() enabled?: boolean;
}

class ModelDto {
  @IsString() providerId: string;
  @IsString() @MinLength(1) modelId: string;
  @IsOptional() @IsString() displayName?: string;
  @IsOptional() @IsNumber() @Min(0) inputPricePerM?: number;
  @IsOptional() @IsNumber() @Min(0) outputPricePerM?: number;
  @IsOptional() @IsInt() @Min(1) contextWindow?: number;
  @IsOptional() @IsBoolean() supportsTools?: boolean;
  @IsOptional() @IsBoolean() supportsVision?: boolean;
}

class UpdateModelDto {
  @IsOptional() @IsString() displayName?: string;
  /** Speed tier for the task router; null clears it. */
  @IsOptional() @IsIn(['fast', 'balanced', 'strong', null]) tier?: 'fast' | 'balanced' | 'strong' | null;
  @IsOptional() @IsNumber() @Min(0) inputPricePerM?: number;
  @IsOptional() @IsNumber() @Min(0) outputPricePerM?: number;
  @IsOptional() @IsInt() @Min(1) contextWindow?: number;
  @IsOptional() @IsBoolean() supportsTools?: boolean;
  @IsOptional() @IsBoolean() supportsVision?: boolean;
  @IsOptional() @IsBoolean() supportsImageOutput?: boolean;
  @IsOptional() @IsBoolean() enabled?: boolean;
}

class TestModelDto {
  @IsString() @MinLength(1) prompt: string;
}

// Never send the encrypted key to the client.
const safeProvider = <T extends { apiKeyEnc: string | null }>({ apiKeyEnc, ...p }: T) => ({ ...p, hasApiKey: !!apiKeyEnc });

@Controller()
export class ModelsController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly gateway: GatewayService,
  ) {}

  private async provider(auth: AuthContext, id: string) {
    const p = await this.db.provider.findFirst({ where: { id, organizationId: auth.organizationId } });
    if (!p) throw new NotFoundException('Provider not found');
    return p;
  }

  private log(auth: AuthContext, action: string, entityType: string, entityId: string, meta?: Record<string, unknown>) {
    return this.audit.log({ organizationId: auth.organizationId, actorType: 'USER', actorId: auth.userId, action, entityType, entityId, meta });
  }

  // ----- Providers -----

  @Get('providers')
  async providers(@Auth() auth: AuthContext) {
    const list = await this.db.provider.findMany({
      where: { organizationId: auth.organizationId },
      include: { _count: { select: { models: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return list.map(safeProvider);
  }

  @Post('providers')
  @MinRole('ADMIN')
  async createProvider(@Auth() auth: AuthContext, @Body() dto: ProviderDto) {
    const p = await this.db.provider.create({
      data: {
        organizationId: auth.organizationId,
        name: dto.name,
        type: dto.type,
        baseUrl: dto.baseUrl || null,
        apiKeyEnc: dto.apiKey ? encrypt(dto.apiKey) : null,
      },
    });
    await this.log(auth, 'provider.created', 'provider', p.id, { type: p.type });
    return safeProvider(p);
  }

  @Patch('providers/:id')
  @MinRole('ADMIN')
  async updateProvider(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: UpdateProviderDto) {
    await this.provider(auth, id);
    const { apiKey, ...rest } = dto;
    const p = await this.db.provider.update({
      where: { id },
      data: { ...rest, ...(apiKey !== undefined && { apiKeyEnc: apiKey ? encrypt(apiKey) : null }) },
    });
    await this.log(auth, 'provider.updated', 'provider', id, { fields: Object.keys(dto) });
    return safeProvider(p);
  }

  @Delete('providers/:id')
  @MinRole('ADMIN')
  async deleteProvider(@Auth() auth: AuthContext, @Param('id') id: string) {
    await this.provider(auth, id);
    const used = await this.db.agentVersion.count({ where: { aiModel: { providerId: id } } });
    if (used) throw new BadRequestException('Agents use models from this provider; disable it instead');
    await this.db.provider.delete({ where: { id } });
    await this.log(auth, 'provider.deleted', 'provider', id);
    return { ok: true };
  }

  @Post('providers/:id/test')
  @MinRole('ADMIN')
  async testProvider(@Auth() auth: AuthContext, @Param('id') id: string) {
    const p = await this.provider(auth, id);
    try {
      const models = await listProviderModels(p);
      return { ok: true, modelCount: models.length, sample: models.slice(0, 10) };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** Adds every model the provider lists that isn't in the catalogue yet (prices default to 0). */
  @Post('providers/:id/sync-models')
  @MinRole('ADMIN')
  async syncModels(@Auth() auth: AuthContext, @Param('id') id: string) {
    const p = await this.provider(auth, id);
    let ids: string[];
    try {
      ids = await listProviderModels(p);
    } catch (e) {
      throw new BadRequestException(`Could not reach provider: ${(e as Error).message}`);
    }
    const existing = new Set(
      (await this.db.aiModel.findMany({ where: { providerId: id }, select: { modelId: true } })).map((m) => m.modelId),
    );
    const fresh = ids.filter((m) => !existing.has(m));
    if (fresh.length)
      await this.db.aiModel.createMany({
        data: fresh.map((modelId) => ({
          organizationId: auth.organizationId, providerId: id, modelId, displayName: modelId, ...guessImageCapabilities(p.type, modelId),
        })),
      });
    await this.log(auth, 'provider.models_synced', 'provider', id, { added: fresh.length });
    return { added: fresh.length, total: ids.length };
  }

  // ----- Model catalogue -----

  @Get('models')
  models(@Auth() auth: AuthContext) {
    return this.db.aiModel.findMany({
      where: { organizationId: auth.organizationId },
      include: { provider: { select: { id: true, name: true, type: true, enabled: true } } },
      orderBy: [{ provider: { name: 'asc' } }, { displayName: 'asc' }],
    });
  }

  @Post('models')
  @MinRole('ADMIN')
  async createModel(@Auth() auth: AuthContext, @Body() dto: ModelDto) {
    await this.provider(auth, dto.providerId);
    if (await this.db.aiModel.findFirst({ where: { providerId: dto.providerId, modelId: dto.modelId } }))
      throw new BadRequestException('This provider already has a model with that ID');
    const m = await this.db.aiModel.create({
      data: {
        ...guessImageCapabilities((await this.provider(auth, dto.providerId)).type, dto.modelId),
        ...dto, displayName: dto.displayName || dto.modelId, organizationId: auth.organizationId,
      },
    });
    await this.log(auth, 'model.created', 'ai_model', m.id, { modelId: m.modelId });
    return m;
  }

  @Patch('models/:id')
  @MinRole('ADMIN')
  async updateModel(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: UpdateModelDto) {
    const m = await this.db.aiModel.findFirst({ where: { id, organizationId: auth.organizationId } });
    if (!m) throw new NotFoundException('Model not found');
    const updated = await this.db.aiModel.update({ where: { id }, data: dto });
    await this.log(auth, 'model.updated', 'ai_model', id, { ...dto });
    return updated;
  }

  @Delete('models/:id')
  @MinRole('ADMIN')
  async deleteModel(@Auth() auth: AuthContext, @Param('id') id: string) {
    const m = await this.db.aiModel.findFirst({ where: { id, organizationId: auth.organizationId } });
    if (!m) throw new NotFoundException('Model not found');
    const used = await this.db.agentVersion.count({ where: { aiModelId: id } });
    if (used) throw new BadRequestException('Agents use this model; disable it instead');
    await this.db.aiModel.delete({ where: { id } });
    await this.log(auth, 'model.deleted', 'ai_model', id, { modelId: m.modelId });
    return { ok: true };
  }

  @Post('models/:id/test')
  @MinRole('OPERATOR')
  testModel(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: TestModelDto) {
    return this.gateway.generate({
      organizationId: auth.organizationId,
      aiModelId: id,
      messages: [{ role: 'user', content: dto.prompt }],
      userId: auth.userId,
      source: 'test',
    });
  }
}
