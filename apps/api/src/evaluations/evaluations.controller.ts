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
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { EvaluationService, MAX_CASES } from './evaluations.service.js';

class CaseDto {
  @IsString() @MinLength(2) @MaxLength(2000) prompt: string;
  @IsString() @MinLength(2) @MaxLength(1000) expectation: string;
}
class CreateSetDto {
  @IsString() agentId: string;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CASES)
  @ValidateNested({ each: true })
  @Type(() => CaseDto)
  cases: CaseDto[];
}
class UpdateSetDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_CASES)
  @ValidateNested({ each: true })
  @Type(() => CaseDto)
  cases?: CaseDto[];
}
class StartDto {
  @IsOptional() @IsString() judgeModelId?: string;
  @IsOptional() @IsString() versionId?: string;
}

@Controller('evaluations')
export class EvaluationsController {
  constructor(
    private readonly evaluations: EvaluationService,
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
      entityType: 'evaluation',
      entityId: id,
      meta,
    });
  }

  @Get('test-sets')
  list(@Auth() auth: AuthContext, @Query('agentId') agentId?: string) {
    return this.evaluations.list(auth.organizationId, agentId);
  }

  @Post('test-sets')
  @MinRole('OPERATOR')
  async create(@Auth() auth: AuthContext, @Body() dto: CreateSetDto) {
    const set = await this.evaluations.create(
      auth.organizationId,
      auth.userId,
      { ...dto, name: dto.name.trim() },
    );
    await this.log(auth, 'evaluation.test_set_created', set.id, {
      name: set.name,
      cases: set.cases.length,
    });
    return set;
  }

  @Get('test-sets/:id')
  get(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.evaluations.get(auth.organizationId, id);
  }

  @Patch('test-sets/:id')
  @MinRole('OPERATOR')
  async update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateSetDto,
  ) {
    const set = await this.evaluations.update(auth.organizationId, id, {
      name: dto.name?.trim(),
      cases: dto.cases,
    });
    await this.log(auth, 'evaluation.test_set_updated', id, { name: set.name });
    return set;
  }

  @Delete('test-sets/:id')
  @MinRole('OPERATOR')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    const set = await this.evaluations.remove(auth.organizationId, id);
    await this.log(auth, 'evaluation.test_set_deleted', id, { name: set.name });
    return { ok: true };
  }

  @Post('test-sets/:id/run')
  @MinRole('OPERATOR')
  async start(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: StartDto,
  ) {
    const run = await this.evaluations.start(
      auth.organizationId,
      auth.userId,
      id,
      dto,
    );
    await this.log(auth, 'evaluation.started', run.id, {
      testSetId: id,
      version: run.versionNumber,
    });
    return run;
  }

  @Get('runs/:id')
  run(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.evaluations.run(auth.organizationId, id);
  }
}
