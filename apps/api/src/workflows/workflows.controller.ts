import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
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
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { MAX_STEPS, WorkflowEngine, type StepSpec } from './workflow-engine.js';

class StepDto {
  @IsString() agentId: string;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsString() @MinLength(5) @MaxLength(4000) instruction: string;
}

class EditStepDto {
  @IsString() @MinLength(1) @MaxLength(60_000) output: string;
}

class WorkflowDto {
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STEPS)
  @ValidateNested({ each: true })
  @Type(() => StepDto)
  steps: StepDto[];
}

class UpdateWorkflowDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STEPS)
  @ValidateNested({ each: true })
  @Type(() => StepDto)
  steps?: StepDto[];
}

class RunDto {
  @IsString() @MinLength(5) @MaxLength(20_000) input: string;
}

/** Starter workflows, built from the specialist team by agent name. */
const STARTERS: {
  name: string;
  description: string;
  steps: { agent: string; name: string; instruction: string }[];
}[] = [
  {
    name: 'Build a feature',
    description:
      'Plan, build, review and finish a software feature with a small team.',
    steps: [
      {
        agent: 'Project Manager',
        name: 'Plan',
        instruction:
          'Turn the request into clear requirements, acceptance criteria, a short technical approach and an ordered task list. Note assumptions and risks.',
      },
      {
        agent: 'Full-Stack Developer',
        name: 'Build',
        instruction:
          'Implement the plan: data model, API and UI. Give complete code with file names and how to run it.',
      },
      {
        agent: 'QA & Test Engineer',
        name: 'Review & test',
        instruction:
          'Review the implementation against the acceptance criteria. List bugs and gaps with fixes, and write the key automated tests.',
      },
      {
        agent: 'Full-Stack Developer',
        name: 'Finish',
        instruction:
          'Apply the QA fixes and deliver the final, complete code with its tests and run instructions.',
      },
    ],
  },
  {
    name: 'Research report',
    description:
      'Research a topic on the web, then write a clear report with sources.',
    steps: [
      {
        agent: 'Researcher',
        name: 'Research',
        instruction:
          'Research the topic with your tools. Collect the key facts, dates, numbers and open questions, each with its source URL.',
      },
      {
        agent: 'Technical Writer',
        name: 'Write report',
        instruction:
          'Write a clear, well-structured report from the research: summary, key findings, details and a Sources list with the URLs. Do not add facts that are not in the research.',
      },
    ],
  },
  {
    name: 'Shopify fix',
    description:
      'Diagnose and fix a Shopify theme or app problem, with a test checklist.',
    steps: [
      {
        agent: 'Shopify Developer',
        name: 'Diagnose & fix',
        instruction:
          'Find the most likely cause and give the complete fix (Liquid, JS, CSS or app code) with where each change goes.',
      },
      {
        agent: 'QA & Test Engineer',
        name: 'Verify',
        instruction:
          'Check the fix for edge cases (mobile, empty cart, multiple currencies, theme editor) and deliver the final fix with a step-by-step test checklist.',
      },
    ],
  },
  {
    name: 'Secure Laravel feature',
    description:
      'Build a Laravel feature, have it security-reviewed, then harden it.',
    steps: [
      {
        agent: 'PHP & Laravel Developer',
        name: 'Build',
        instruction:
          'Implement the feature the Laravel way (routes, controller, Form Request, model, migration, views or API resources).',
      },
      {
        agent: 'Security Reviewer',
        name: 'Security review',
        instruction:
          'Review the implementation for OWASP risks (validation, authorization, mass assignment, injection, file uploads, secrets). List each finding with its fix.',
      },
      {
        agent: 'PHP & Laravel Developer',
        name: 'Harden',
        instruction:
          'Apply every security fix and deliver the final, complete code.',
      },
    ],
  },
  {
    name: 'Database change',
    description:
      'Design a schema change, then plan a safe rollout to production.',
    steps: [
      {
        agent: 'Database Architect',
        name: 'Design',
        instruction:
          'Design the schema change: tables, columns, indexes and the migration SQL, with how existing data is handled.',
      },
      {
        agent: 'DevOps & Cloud Engineer',
        name: 'Rollout plan',
        instruction:
          'Deliver the final rollout plan: backup, zero-downtime migration steps, verification queries and the rollback procedure, including the final migration code.',
      },
    ],
  },
];

@Controller()
export class WorkflowsController {
  constructor(
    private readonly db: PrismaService,
    private readonly engine: WorkflowEngine,
    private readonly audit: AuditService,
  ) {}

  private async workflow(auth: AuthContext, id: string) {
    const w = await this.db.workflow.findFirst({
      where: { id, organizationId: auth.organizationId },
    });
    if (!w) throw new NotFoundException('Workflow not found');
    return w;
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
      entityType: 'workflow',
      entityId: id,
      meta,
    });
  }

  @Get('workflows')
  async list(@Auth() auth: AuthContext) {
    const [workflows, agents] = await Promise.all([
      this.db.workflow.findMany({
        where: { organizationId: auth.organizationId },
        include: { _count: { select: { runs: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
      this.db.agent.findMany({
        where: { organizationId: auth.organizationId },
        select: { id: true, name: true },
      }),
    ]);
    const name = new Map(agents.map((a) => [a.id, a.name]));
    return workflows.map((w) => ({
      ...w,
      steps: (w.steps as unknown as StepSpec[]).map((s) => ({
        ...s,
        agentName: name.get(s.agentId) ?? 'Deleted agent',
      })),
    }));
  }

  @Post('workflows')
  @MinRole('OPERATOR')
  async create(@Auth() auth: AuthContext, @Body() dto: WorkflowDto) {
    await this.engine.validateSteps(auth.organizationId, dto.steps);
    const w = await this.db.workflow.create({
      data: {
        organizationId: auth.organizationId,
        name: dto.name,
        description: dto.description,
        steps: dto.steps as object[],
        createdById: auth.userId,
      },
    });
    await this.log(auth, 'workflow.created', w.id, {
      name: w.name,
      steps: dto.steps.length,
    });
    return w;
  }

  @Patch('workflows/:id')
  @MinRole('OPERATOR')
  async update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateWorkflowDto,
  ) {
    await this.workflow(auth, id);
    if (dto.steps)
      await this.engine.validateSteps(auth.organizationId, dto.steps);
    const w = await this.db.workflow.update({
      where: { id },
      data: {
        name: dto.name,
        description: dto.description,
        ...(dto.steps && { steps: dto.steps as object[] }),
      },
    });
    await this.log(auth, 'workflow.updated', id, { fields: Object.keys(dto) });
    return w;
  }

  @Delete('workflows/:id')
  @MinRole('OPERATOR')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    await this.workflow(auth, id);
    await this.db.workflow.delete({ where: { id } });
    await this.log(auth, 'workflow.deleted', id);
    return { ok: true };
  }

  /** Adds the starter workflows whose agents exist in this organization (skips names already used). */
  @Post('workflows/starters')
  @MinRole('OPERATOR')
  async addStarters(@Auth() auth: AuthContext) {
    const [agents, existing] = await Promise.all([
      this.db.agent.findMany({
        where: {
          organizationId: auth.organizationId,
          status: { in: ['ACTIVE', 'DRAFT'] },
        },
        select: { id: true, name: true },
      }),
      this.db.workflow.findMany({
        where: { organizationId: auth.organizationId },
        select: { name: true },
      }),
    ]);
    const used = new Set(existing.map((w) => w.name.toLowerCase()));
    const byName = (n: string) =>
      agents.find((a) => a.name.toLowerCase() === n.toLowerCase());
    const created: string[] = [];
    const missing: string[] = [];
    for (const s of STARTERS) {
      if (used.has(s.name.toLowerCase())) continue;
      const lacking = s.steps
        .filter((st) => !byName(st.agent))
        .map((st) => st.agent);
      if (lacking.length) {
        missing.push(`${s.name} (needs ${[...new Set(lacking)].join(', ')})`);
        continue;
      }
      await this.db.workflow.create({
        data: {
          organizationId: auth.organizationId,
          name: s.name,
          description: s.description,
          createdById: auth.userId,
          steps: s.steps.map((st) => ({
            agentId: byName(st.agent)!.id,
            name: st.name,
            instruction: st.instruction,
          })),
        },
      });
      created.push(s.name);
    }
    if (created.length)
      await this.log(auth, 'workflow.starters_added', '-', { created });
    return { created, missing };
  }

  @Post('workflows/:id/run')
  @MinRole('OPERATOR')
  async run(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: RunDto,
  ) {
    const w = await this.workflow(auth, id);
    return this.engine.start({
      organizationId: auth.organizationId,
      userId: auth.userId,
      workflowId: w.id,
      name: w.name,
      input: dto.input,
      steps: w.steps as unknown as StepSpec[],
    });
  }

  @Get('workflow-runs')
  runs(@Auth() auth: AuthContext, @Query('workflowId') workflowId?: string) {
    return this.db.workflowRun.findMany({
      where: {
        organizationId: auth.organizationId,
        ...(workflowId && { workflowId }),
      },
      include: {
        steps: {
          orderBy: { index: 'asc' },
          select: { index: true, agentName: true, name: true, status: true },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }

  @Get('workflow-runs/:id')
  async getRun(@Auth() auth: AuthContext, @Param('id') id: string) {
    const run = await this.db.workflowRun.findFirst({
      where: { id, organizationId: auth.organizationId },
      include: { steps: { orderBy: { index: 'asc' } } },
    });
    if (!run) throw new NotFoundException('Run not found');
    return run;
  }

  @Post('workflow-runs/:id/cancel')
  @MinRole('OPERATOR')
  cancel(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.engine.cancel(auth.organizationId, id);
  }

  /** Pause: the step working now is stopped and runs again on Resume. */
  @Post('workflow-runs/:id/pause')
  @MinRole('OPERATOR')
  pause(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.engine.pause(auth.organizationId, id);
  }

  @Post('workflow-runs/:id/resume')
  @MinRole('OPERATOR')
  resume(@Auth() auth: AuthContext, @Param('id') id: string) {
    return this.engine.resume(auth.organizationId, id);
  }

  /** Correct a finished step's output while the run is paused; later steps build on the edited text. */
  @Patch('workflow-runs/:id/steps/:stepId')
  @MinRole('OPERATOR')
  async editStep(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Param('stepId') stepId: string,
    @Body() dto: EditStepDto,
  ) {
    const step = await this.engine.editStep(
      auth.organizationId,
      id,
      stepId,
      dto.output,
    );
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'workflow.step_edited',
      entityType: 'workflow_run',
      entityId: id,
      meta: { step: step.index + 1, name: step.name },
    });
    return step;
  }
}
