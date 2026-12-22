import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import {
  MAX_MEMORY_CHARS,
  MEMORY_KINDS,
  MEMORY_SCOPES,
  MemoryService,
  type MemoryKind,
  type MemoryScope,
} from './memory.service.js';

class CreateMemoryDto {
  @IsString() @MaxLength(MAX_MEMORY_CHARS * 2) content: string;
  @IsOptional() @IsIn(MEMORY_KINDS) kind?: MemoryKind;
  @IsOptional() @IsIn(MEMORY_SCOPES) scope?: MemoryScope;
  @IsOptional() @IsString() agentId?: string;
}

class UpdateMemoryDto {
  @IsOptional() @IsString() @MaxLength(MAX_MEMORY_CHARS * 2) content?: string;
  @IsOptional() @IsIn(MEMORY_KINDS) kind?: MemoryKind;
  @IsOptional() @IsIn(MEMORY_SCOPES) scope?: MemoryScope;
  @IsOptional() @IsString() agentId?: string;
  @IsOptional() @IsBoolean() verified?: boolean;
}

/** The memory browser: people see, add, correct, confirm and delete what is remembered. */
@Controller('memory')
export class MemoryController {
  constructor(
    private readonly memory: MemoryService,
    private readonly audit: AuditService,
  ) {}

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
      entityType: 'memory',
      entityId: id,
      meta,
    });
  }

  @Get()
  list(
    @Auth() auth: AuthContext,
    @Query('scope') scope?: string,
    @Query('kind') kind?: string,
    @Query('verified') verified?: string,
    @Query('agentId') agentId?: string,
    @Query('q') q?: string,
  ) {
    return this.memory.list(auth.organizationId, {
      scope,
      kind,
      agentId,
      q,
      verified: verified === undefined ? undefined : verified === 'true',
    });
  }

  @Post()
  @MinRole('OPERATOR')
  async create(@Auth() auth: AuthContext, @Body() dto: CreateMemoryDto) {
    const m = await this.memory.create(auth.organizationId, auth.userId, dto);
    await this.log(auth, 'memory.created', m.id, {
      scope: m.scope,
      kind: m.kind,
      summary: m.content.slice(0, 120),
    });
    return m;
  }

  @Patch(':id')
  @MinRole('REVIEWER')
  async update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateMemoryDto,
  ) {
    // Only the fields the person actually sent count (declared-but-empty fields also exist on the object).
    const sent = Object.entries(dto).filter(([, v]) => v !== undefined);
    const m = await this.memory.update(
      auth.organizationId,
      auth.userId,
      id,
      dto,
    );
    await this.log(
      auth,
      dto.verified !== undefined && sent.length === 1
        ? dto.verified
          ? 'memory.verified'
          : 'memory.unverified'
        : 'memory.updated',
      id,
      { summary: m.content.slice(0, 120) },
    );
    return m;
  }

  @Delete(':id')
  @MinRole('REVIEWER')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    const m = await this.memory.delete(auth.organizationId, id);
    await this.log(auth, 'memory.deleted', id, {
      scope: m.scope,
      source: m.source,
      summary: m.content.slice(0, 120),
    });
    return { ok: true };
  }
}
