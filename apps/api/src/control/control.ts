import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { IsObject, IsOptional, IsString, MaxLength } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import {
  actionSchemas,
  executeAction,
  riskOf,
  summarize,
  type ActionName,
  type Risk,
} from '../tools/action-tools.js';
import { RunRegistry } from './runs.js';

export const APPROVAL_STATUSES = [
  'PENDING',
  'RUNNING',
  'REJECTED',
  'DONE',
  'FAILED',
] as const;

/** Risky actions agents asked for, waiting for a person. Approving one carries it out. */
@Injectable()
export class ApprovalService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async request(r: {
    organizationId: string;
    agentId: string;
    agentName: string;
    userId?: string;
    source: string;
    tool: ActionName;
    risk: Risk;
    input: Record<string, unknown>;
    summary: string;
  }) {
    const a = await this.db.approval.create({
      data: { ...r, input: r.input as object },
    });
    await this.audit.log({
      organizationId: r.organizationId,
      actorType: 'AGENT',
      actorId: r.agentId,
      action: 'approval.requested',
      entityType: 'approval',
      entityId: a.id,
      meta: { tool: r.tool, summary: r.summary },
    });
    return a.id;
  }

  private async pending(auth: AuthContext, id: string) {
    const a = await this.db.approval.findFirst({
      where: { id, organizationId: auth.organizationId },
    });
    if (!a) throw new NotFoundException('Approval not found');
    if (a.status !== 'PENDING')
      throw new ConflictException(
        `Already decided (${a.status.toLowerCase()})`,
      );
    return a;
  }

  /** Approve, optionally with an edited request; AIOS then carries the action out. */
  async approve(
    auth: AuthContext,
    id: string,
    edited?: Record<string, unknown>,
    note?: string,
  ) {
    const a = await this.pending(auth, id);
    const tool = a.tool as ActionName;
    const parsed = actionSchemas[tool].safeParse(edited ?? a.input);
    if (!parsed.success)
      throw new BadRequestException(
        `The request is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`,
      );
    const input = parsed.data as Record<string, unknown>;
    // Claim it first, so a double click cannot run it twice.
    const claimed = await this.db.approval.updateMany({
      where: { id, status: 'PENDING' },
      data: {
        status: 'RUNNING',
        decidedById: auth.userId,
        decidedAt: new Date(),
        note,
        input: input as object,
        summary: summarize(tool, input),
        risk: riskOf(tool, input),
      },
    });
    if (!claimed.count) throw new ConflictException('Already decided');

    let status = 'DONE';
    let result: unknown = null;
    let error: string | null = null;
    try {
      result = await executeAction(tool, input);
    } catch (e) {
      status = 'FAILED';
      error = (e as Error).message;
    }
    const done = await this.db.approval.update({
      where: { id },
      data: { status, result: result as object, error },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'approval.approved',
      entityType: 'approval',
      entityId: id,
      meta: { tool, edited: !!edited, outcome: status, error },
    });
    return done;
  }

  async reject(auth: AuthContext, id: string, note?: string) {
    await this.pending(auth, id);
    const done = await this.db.approval.update({
      where: { id },
      data: {
        status: 'REJECTED',
        decidedById: auth.userId,
        decidedAt: new Date(),
        note,
      },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'approval.rejected',
      entityType: 'approval',
      entityId: id,
      meta: { note },
    });
    return done;
  }
}

class DecideDto {
  @IsOptional() @IsObject() input?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

@Controller('approvals')
export class ApprovalsController {
  constructor(
    private readonly db: PrismaService,
    private readonly approvals: ApprovalService,
  ) {}

  @Get()
  list(@Auth() auth: AuthContext, @Query('status') status?: string) {
    return this.db.approval.findMany({
      where: { organizationId: auth.organizationId, ...(status && { status }) },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  @Post(':id/approve')
  @MinRole('OPERATOR')
  approve(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: DecideDto,
  ) {
    return this.approvals.approve(auth, id, dto.input, dto.note);
  }

  @Post(':id/reject')
  @MinRole('OPERATOR')
  reject(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: DecideDto,
  ) {
    return this.approvals.reject(auth, id, dto.note);
  }
}

/** Kill switch and live runs. */
@Controller('control')
export class ControlController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly runs: RunRegistry,
  ) {}

  @Get('status')
  async status(@Auth() auth: AuthContext) {
    const org = await this.db.organization.findUnique({
      where: { id: auth.organizationId },
      select: { haltedAt: true, haltedById: true },
    });
    const pendingApprovals = await this.db.approval.count({
      where: { organizationId: auth.organizationId, status: 'PENDING' },
    });
    return {
      halted: !!org?.haltedAt,
      haltedAt: org?.haltedAt ?? null,
      pendingApprovals,
      runs: this.runs.list(auth.organizationId),
    };
  }

  /** Emergency stop: stops every run now and blocks new ones until someone resumes. */
  @Post('stop-all')
  @MinRole('OPERATOR')
  async stopAll(@Auth() auth: AuthContext) {
    await this.db.organization.update({
      where: { id: auth.organizationId },
      data: { haltedAt: new Date(), haltedById: auth.userId },
    });
    const stopped = this.runs.stopAll(auth.organizationId);
    const workflows = await this.db.workflowRun.updateMany({
      where: { organizationId: auth.organizationId, status: 'RUNNING' },
      data: { cancelRequested: true },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'control.stop_all',
      meta: { runsStopped: stopped, workflowsCancelled: workflows.count },
    });
    return {
      ok: true,
      runsStopped: stopped,
      workflowsCancelled: workflows.count,
    };
  }

  @Post('resume')
  @MinRole('ADMIN')
  async resume(@Auth() auth: AuthContext) {
    await this.db.organization.update({
      where: { id: auth.organizationId },
      data: { haltedAt: null, haltedById: null },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'control.resumed',
    });
    return { ok: true };
  }

  @Post('runs/:id/stop')
  @MinRole('OPERATOR')
  async stopRun(@Auth() auth: AuthContext, @Param('id') id: string) {
    const stopped = this.runs.stop(auth.organizationId, id);
    if (!stopped) throw new NotFoundException('That run has already finished');
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'control.run_stopped',
      entityType: 'run',
      entityId: id,
    });
    return { ok: true };
  }
}
