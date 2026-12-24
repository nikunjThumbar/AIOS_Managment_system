import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Injectable,
  Logger,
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
  checkPolicy,
  executeAction,
  idsOf,
  policyOf,
  riskOf,
  summarize,
  type ActionName,
  type Risk,
} from '../tools/action-tools.js';
import { RunRegistry } from './runs.js';
import { DataSourceService } from './data-sources.js';
import { IntegrationService } from '../integrations/integrations.service.js';
import nodemailer from 'nodemailer';
import type { Approval } from '../generated/prisma/client.js';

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
  private readonly listeners: ((a: Approval) => void)[] = [];

  /** Called after every decision, once the outcome is stored (workflows continue from here). */
  onDecided(fn: (a: Approval) => void) {
    this.listeners.push(fn);
  }

  private decided(a: Approval) {
    for (const fn of this.listeners) fn(a);
    return a;
  }

  private readonly log = new Logger('Approvals');

  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly sources: DataSourceService,
    private readonly integrations: IntegrationService,
  ) {}

  /** The agent's current policy and data sources, used to re-check a request when a person edits and approves it. */
  private async policyFor(agentId: string) {
    const agent = await this.db.agent.findUnique({
      where: { id: agentId },
      select: { currentVersionId: true },
    });
    const v = agent?.currentVersionId
      ? await this.db.agentVersion.findUnique({
          where: { id: agent.currentVersionId },
        })
      : null;
    return {
      policy: policyOf(v),
      sourceIds: idsOf(v?.dataSourceIds),
      integrationIds: idsOf(v?.integrationIds),
    };
  }

  /** Tells the organization's owners and admins by email (when an email server is set up) that something waits for them. */
  private async notify(
    organizationId: string,
    agentName: string,
    summary: string,
  ) {
    const smtp = process.env.SMTP_URL;
    if (!smtp) return;
    const admins = await this.db.membership.findMany({
      where: { organizationId, role: { in: ['OWNER', 'ADMIN'] } },
      include: { user: { select: { email: true } } },
    });
    if (!admins.length) return;
    const link = `${process.env.WEB_ORIGIN ?? 'http://localhost:3000'}/control`;
    await nodemailer.createTransport(smtp).sendMail({
      from: process.env.SMTP_FROM || 'AIOS <no-reply@localhost>',
      to: admins.map((m) => m.user.email).join(','),
      subject: `AIOS: approval needed. ${summary}`.slice(0, 150),
      text: `${agentName} is waiting for a decision:\n\n${summary}\n\nApprove, edit or reject it in the Control Center: ${link}`,
    });
  }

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
    workflowRunId?: string;
    stepId?: string;
  }) {
    const a = await this.db.approval.create({
      data: { ...r, input: r.input as object },
    });
    this.notify(r.organizationId, r.agentName, r.summary).catch((e) =>
      this.log.warn(
        `Could not send the approval notification: ${(e as Error).message}`,
      ),
    );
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
    // An edited request must still respect the agent's policy.
    const { policy, sourceIds, integrationIds } = await this.policyFor(
      a.agentId,
    );
    try {
      checkPolicy(tool, input, policy);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    // An integration action may only use a connection the agent was given (even if the approver edited the name).
    if (tool === 'mcp_call' || tool === 'send_slack') {
      const wanted = String(input.server ?? input.integration);
      const allowed = await this.integrations.forAgent(
        a.organizationId,
        integrationIds,
      );
      if (!allowed.some((i) => i.name === wanted))
        throw new BadRequestException(
          `This agent may not use the integration "${wanted}"`,
        );
    }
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
        risk: riskOf(tool, input, true),
      },
    });
    if (!claimed.count) throw new ConflictException('Already decided');

    let status = 'DONE';
    let result: unknown = null;
    let error: string | null = null;
    try {
      result = await executeAction(
        tool,
        input,
        (n) => this.sources.resolve(a.organizationId, n, sourceIds),
        {
          callMcp: (s, t, args) =>
            this.integrations.callMcp(a.organizationId, s, t, args),
          postSlack: (n, text) =>
            this.integrations.postSlack(a.organizationId, n, text),
        },
      );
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
    return this.decided(done);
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
    return this.decided(done);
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
