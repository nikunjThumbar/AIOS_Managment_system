import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { IntegrationService } from './integrations.service.js';

class CreateDto {
  @IsIn(['mcp', 'slack']) type: 'mcp' | 'slack';
  @IsString() @MinLength(2) @MaxLength(40) name: string;
  /** MCP: the server address. Slack: the incoming webhook address. */
  @IsString() @MinLength(8) @MaxLength(2000) url: string;
  /** MCP only: headers such as an API key the server needs. Stored encrypted, never shown again. */
  @IsOptional() @IsObject() headers?: Record<string, string>;
  @IsOptional() @IsBoolean() requireApproval?: boolean;
}
class UpdateDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(40) name?: string;
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() requireApproval?: boolean;
  @IsOptional() @IsString() @MinLength(8) @MaxLength(2000) url?: string;
  @IsOptional() @IsObject() headers?: Record<string, string>;
}

/** Everyone can see which integrations exist (to pick them for agents); only administrators change them. */
@Controller('integrations')
export class IntegrationsController {
  constructor(
    private readonly integrations: IntegrationService,
    private readonly audit: AuditService,
  ) {}

  private log(
    auth: AuthContext,
    action: string,
    id: string,
    meta: Record<string, unknown>,
  ) {
    return this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action,
      entityType: 'integration',
      entityId: id,
      meta,
    });
  }

  @Get()
  async list(@Auth() auth: AuthContext) {
    return (await this.integrations.list(auth.organizationId)).map((i) =>
      this.integrations.view(i),
    );
  }

  @Post()
  @MinRole('ADMIN')
  async create(@Auth() auth: AuthContext, @Body() dto: CreateDto) {
    const i = await this.integrations.create(auth.organizationId, auth.userId, {
      ...dto,
      name: dto.name.trim(),
    });
    await this.log(auth, 'integration.created', i.id, {
      type: i.type,
      name: i.name,
      requireApproval: i.requireApproval,
    });
    return this.integrations.view(i);
  }

  @Patch(':id')
  @MinRole('ADMIN')
  async update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateDto,
  ) {
    const i = await this.integrations.update(auth.organizationId, id, {
      ...dto,
      name: dto.name?.trim(),
    });
    await this.log(auth, 'integration.updated', id, {
      name: i.name,
      enabled: i.enabled,
      requireApproval: i.requireApproval,
      addressChanged: !!dto.url,
      headersChanged: !!dto.headers,
    });
    return this.integrations.view(i);
  }

  @Delete(':id')
  @MinRole('ADMIN')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    const i = await this.integrations.remove(auth.organizationId, id);
    await this.log(auth, 'integration.deleted', id, {
      type: i.type,
      name: i.name,
    });
    return { ok: true };
  }

  /** MCP: connect and list the tools the server offers. */
  @Post(':id/check')
  @MinRole('ADMIN')
  async check(@Auth() auth: AuthContext, @Param('id') id: string) {
    const result = await this.integrations.check(auth.organizationId, id);
    await this.log(auth, 'integration.checked', id, { ok: result.ok });
    return result;
  }

  /** Slack: post a test message so you can see it arrives. */
  @Post(':id/test-message')
  @MinRole('ADMIN')
  async testMessage(@Auth() auth: AuthContext, @Param('id') id: string) {
    const i = await this.integrations.get(auth.organizationId, id);
    try {
      await this.integrations.postSlack(
        auth.organizationId,
        i.name,
        'AIOS test message: this connection works.',
      );
      await this.log(auth, 'integration.test_message', id, { ok: true });
      return { ok: true };
    } catch (e) {
      await this.log(auth, 'integration.test_message', id, { ok: false });
      return { ok: false, error: (e as Error).message.slice(0, 300) };
    }
  }
}
