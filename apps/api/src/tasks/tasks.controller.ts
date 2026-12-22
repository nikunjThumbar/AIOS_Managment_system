import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { AgentRunnerService } from '../agents/agent-runner.service.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { hasRole } from '../common/roles.js';
import { TaskRouter, type Tier } from './task-router.js';
import { RoutingService } from '../routing/routing.service.js';
import { WorkflowEngine, type StepSpec } from '../workflows/workflow-engine.js';

class CreateTaskDto {
  @IsString() @MinLength(5) @MaxLength(20_000) description: string;
  /** Skip the router's agent choice and send the task to this agent (single-agent work). */
  @IsOptional() @IsString() agentId?: string;
  /** Run this saved workflow on the task. */
  @IsOptional() @IsString() workflowId?: string;
  /** auto: the router decides single agent or team (default); single: one agent only. */
  @IsOptional() @IsIn(['auto', 'single']) mode?: 'auto' | 'single';
}

/** "Design the database schema for todos and users" → "Design the database schema for todos". */
export const stepName = (goal: string) => {
  const words = goal
    .replace(/[.:;].*$/, '')
    .trim()
    .split(/\s+/);
  const name = words.slice(0, 6).join(' ');
  return (words.length > 6 ? `${name}…` : name).slice(0, 80) || 'Step';
};

const PRIORITY_RANK: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

@Injectable()
export class TaskService implements OnModuleInit {
  private readonly log = new Logger('Tasks');

  constructor(
    private readonly db: PrismaService,
    private readonly router: TaskRouter,
    private readonly routing: RoutingService,
    private readonly runner: AgentRunnerService,
    private readonly audit: AuditService,
    private readonly workflows: WorkflowEngine,
  ) {}

  /** Tasks run in this process; any still "running" after a restart were interrupted. */
  async onModuleInit() {
    const { count } = await this.db.task.updateMany({
      where: { status: { in: ['ROUTING', 'RUNNING'] } },
      data: {
        status: 'FAILED',
        error:
          'Interrupted: the server restarted while this task was running. Press Retry.',
        finishedAt: new Date(),
      },
    });
    if (count) this.log.warn(`Marked ${count} interrupted task(s) as failed`);
  }

  async create(auth: AuthContext, dto: CreateTaskDto) {
    let route = await this.router.route(
      auth.organizationId,
      auth.userId,
      dto.description,
    );
    if (dto.agentId) {
      const chosen = await this.db.agent.findFirst({
        where: {
          id: dto.agentId,
          organizationId: auth.organizationId,
          status: { in: ['ACTIVE', 'DRAFT'] },
        },
      });
      if (!chosen)
        throw new BadRequestException(
          'That agent cannot take tasks (it is missing, paused or retired)',
        );
      route = {
        ...route,
        agentId: chosen.id,
        reason: `You chose ${chosen.name}. ${route.reason}`,
      };
    }

    // Team work: a saved workflow, or the router's team plan (unless one agent was asked for).
    let team: { name: string; steps: StepSpec[]; workflowId?: string } | null =
      null;
    if (dto.workflowId) {
      const w = await this.db.workflow.findFirst({
        where: { id: dto.workflowId, organizationId: auth.organizationId },
      });
      if (!w) throw new BadRequestException('Workflow not found');
      team = {
        name: w.name,
        steps: w.steps as unknown as StepSpec[],
        workflowId: w.id,
      };
      route = {
        ...route,
        reason: `Running the "${w.name}" workflow. ${route.reason}`,
      };
    } else if (!dto.agentId && dto.mode !== 'single' && route.plan) {
      team = {
        name: `Team plan: ${route.title}`,
        // Name each step after its job (first words of the goal); the agent's name is shown beside it anyway.
        steps: route.plan.map((p) => ({
          agentId: p.agentId,
          name: stepName(p.goal),
          instruction: p.goal,
        })),
      };
    }
    if (team) {
      await this.workflows.validateSteps(auth.organizationId, team.steps);
      route = { ...route, agentId: team.steps[0].agentId };
    }

    const planned = await this.pickModel(auth.organizationId, route.tier);
    const task = await this.db.task.create({
      data: {
        organizationId: auth.organizationId,
        userId: auth.userId,
        title: route.title,
        description: dto.description,
        status: 'RUNNING',
        priority: route.priority,
        complexity: route.complexity,
        modelTier: route.tier,
        agentId: route.agentId,
        plannedModel: planned?.name ?? null,
        routedBy: route.routedBy,
        routerReason: route.reason,
        routingMs: route.routingMs,
        startedAt: new Date(),
      },
      include: { agent: { select: { id: true, name: true } } },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'task.created',
      entityType: 'task',
      entityId: task.id,
      meta: {
        agent: task.agent?.name,
        priority: task.priority,
        tier: task.modelTier,
        routedBy: task.routedBy,
        team: team?.steps.length ?? 0,
      },
    });
    if (team) {
      const run = await this.workflows.start({
        organizationId: auth.organizationId,
        userId: auth.userId,
        name: team.name,
        input: dto.description,
        steps: team.steps,
        workflowId: team.workflowId,
        taskId: task.id,
        preferredModelId: planned?.id,
      });
      return this.db.task.update({
        where: { id: task.id },
        data: { workflowRunId: run.id },
        include: { agent: { select: { id: true, name: true } } },
      });
    }
    void this.execute(task.id, auth, planned?.id);
    return task;
  }

  async retry(auth: AuthContext, id: string) {
    const task = await this.get(auth, id);
    if (task.status === 'RUNNING' || task.status === 'ROUTING')
      throw new BadRequestException('This task is still running');
    const planned = await this.pickModel(
      auth.organizationId,
      (task.modelTier as Tier) ?? 'balanced',
    );
    await this.db.task.update({
      where: { id },
      data: {
        status: 'RUNNING',
        error: null,
        result: null,
        resultMeta: undefined,
        startedAt: new Date(),
        finishedAt: null,
        plannedModel: planned?.name ?? null,
      },
    });
    if (task.workflowRunId) {
      // Team task: run the same steps again as a new workflow run.
      const prev = await this.db.workflowRun.findUniqueOrThrow({
        where: { id: task.workflowRunId },
        include: { steps: { orderBy: { index: 'asc' } } },
      });
      const run = await this.workflows.start({
        organizationId: auth.organizationId,
        userId: task.userId,
        name: prev.name,
        input: task.description,
        workflowId: prev.workflowId ?? undefined,
        steps: prev.steps
          .filter((st) => st.agentId)
          .map((st) => ({
            agentId: st.agentId!,
            name: st.name,
            instruction: st.instruction,
          })),
        taskId: id,
        preferredModelId: planned?.id,
      });
      await this.db.task.update({
        where: { id },
        data: { workflowRunId: run.id },
      });
      return { ok: true };
    }
    void this.execute(id, auth, planned?.id);
    return { ok: true };
  }

  /** The best enabled model for the tier by the company's routing mode; null = use the agent's own model. */
  private pickModel(organizationId: string, tier: Tier) {
    return this.routing.pick(organizationId, tier);
  }

  private async execute(
    taskId: string,
    auth: AuthContext,
    preferredModelId?: string,
  ) {
    const task = await this.db.task.findUniqueOrThrow({
      where: { id: taskId },
    });
    try {
      if (!task.agentId) throw new Error('No agent assigned');
      const r = await this.runner.run({
        organizationId: auth.organizationId,
        userId: task.userId,
        agentId: task.agentId,
        message: task.description,
        preferredModelId,
        source: 'task',
      });
      await this.db.task.update({
        where: { id: taskId },
        data: {
          status: 'DONE',
          result: r.text,
          resultMeta: r.meta as object,
          answeredBy: r.model,
          conversationId: r.conversationId,
          finishedAt: new Date(),
        },
      });
    } catch (e) {
      const message = ((e as Error).message ?? 'Unknown error').slice(0, 2000);
      this.log.warn(`Task ${taskId} failed: ${message.slice(0, 200)}`);
      await this.db.task.update({
        where: { id: taskId },
        data: { status: 'FAILED', error: message, finishedAt: new Date() },
      });
    }
  }

  async get(auth: AuthContext, id: string) {
    const t = await this.db.task.findFirst({
      where: { id, organizationId: auth.organizationId },
      include: { agent: { select: { id: true, name: true, role: true } } },
    });
    if (!t) throw new NotFoundException('Task not found');
    return t;
  }

  list(auth: AuthContext, status?: string) {
    return this.db.task.findMany({
      where: { organizationId: auth.organizationId, ...(status && { status }) },
      include: { agent: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  /** Counts plus the tasks that need a person's attention: failed, or urgent and not finished. */
  async summary(auth: AuthContext) {
    const tasks = await this.db.task.findMany({
      where: { organizationId: auth.organizationId },
      select: {
        id: true,
        title: true,
        status: true,
        priority: true,
        error: true,
        createdAt: true,
        agent: { select: { name: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const count = (f: (t: (typeof tasks)[number]) => boolean) =>
      tasks.filter(f).length;
    const needsAttention = tasks
      .filter(
        (t) =>
          t.status === 'FAILED' ||
          ((t.priority === 'critical' || t.priority === 'high') &&
            t.status !== 'DONE'),
      )
      .sort(
        (a, b) =>
          (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9),
      )
      .slice(0, 10);
    return {
      total: tasks.length,
      running: count((t) => t.status === 'RUNNING' || t.status === 'ROUTING'),
      done: count((t) => t.status === 'DONE'),
      failed: count((t) => t.status === 'FAILED'),
      urgentOpen: count(
        (t) =>
          (t.priority === 'critical' || t.priority === 'high') &&
          t.status !== 'DONE',
      ),
      needsAttention,
    };
  }

  async remove(auth: AuthContext, id: string) {
    const t = await this.get(auth, id);
    if (t.userId !== auth.userId && !hasRole(auth.role, 'ADMIN'))
      throw new ForbiddenException(
        'Only the creator or an admin can delete a task',
      );
    if (t.status === 'RUNNING')
      throw new BadRequestException(
        'Wait for the task to finish before deleting it',
      );
    await this.db.task.delete({ where: { id } });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'task.deleted',
      entityType: 'task',
      entityId: id,
    });
    return { ok: true };
  }
}

@Controller('tasks')
export class TasksController {
  constructor(private readonly tasks: TaskService) {}

  @Get()
  list(@Auth() auth: AuthContext, @Query('status') status?: string) {
    return this.tasks.list(auth, status);
  }

  @Get('summary')
  summary(@Auth() auth: AuthContext) {
    return this.tasks.summary(auth);
  }

  @Get(':id')
  get(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.tasks.get(auth, id);
  }

  @Post()
  @MinRole('OPERATOR')
  create(@Auth() auth: AuthContext, @Body() dto: CreateTaskDto) {
    return this.tasks.create(auth, dto);
  }

  @Post(':id/retry')
  @MinRole('OPERATOR')
  retry(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.tasks.retry(auth, id);
  }

  @Delete(':id')
  @MinRole('OPERATOR')
  remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.tasks.remove(auth, id);
  }
}
