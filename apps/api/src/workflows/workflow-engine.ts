import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AgentRunnerService } from '../agents/agent-runner.service.js';
import { AuditService } from '../audit/audit.js';

export interface StepSpec {
  agentId: string;
  name: string;
  instruction: string;
}

/** Earlier steps' work passed to the next agent is trimmed to stay inside free-tier token limits. */
const MAX_PREVIOUS_CHARS_EACH = 4_000;
const MAX_PREVIOUS_CHARS_TOTAL = 12_000;
export const MAX_STEPS = 8;

const trim = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…[trimmed]` : s);

/** The message one step's agent receives: the task, the team's work so far, and its own job. */
export function buildStepMessage(
  input: string,
  previous: { name: string; agentName: string; output: string }[],
  step: { name: string; instruction: string },
  index: number,
  total: number,
) {
  let budget = MAX_PREVIOUS_CHARS_TOTAL;
  // Keep the most recent work in full where possible; older steps get trimmed first.
  const parts = [...previous].reverse().map((p) => {
    const text = trim(p.output, Math.max(500, Math.min(MAX_PREVIOUS_CHARS_EACH, budget)));
    budget -= text.length;
    return `### Step ${previous.indexOf(p) + 1}: ${p.name} (${p.agentName})\n${text}`;
  }).reverse();

  return [
    '## Overall task',
    input,
    ...(parts.length ? ['', '## Work done so far by the team', ...parts] : []),
    '',
    `## Your job (step ${index + 1} of ${total}: ${step.name})`,
    step.instruction,
    index === total - 1
      ? 'You are the final step: build on the team\'s work and deliver the complete final result for the person who asked.'
      : 'Build on the team\'s work above without repeating it. Produce only your part; the next specialist continues from it.',
  ].join('\n');
}

@Injectable()
export class WorkflowEngine implements OnModuleInit {
  private readonly log = new Logger('Workflows');

  constructor(
    private readonly db: PrismaService,
    private readonly runner: AgentRunnerService,
    private readonly audit: AuditService,
  ) {}

  /** Runs execute in this process; any still running after a restart were interrupted. */
  async onModuleInit() {
    const runs = await this.db.workflowRun.findMany({ where: { status: 'RUNNING' }, select: { id: true } });
    for (const r of runs) await this.finish(r.id, 'FAILED', 'Interrupted: the server restarted while this workflow was running.');
    if (runs.length) this.log.warn(`Marked ${runs.length} interrupted workflow run(s) as failed`);
  }

  /** Checks that every step's agent exists in the organization and can take work. */
  async validateSteps(organizationId: string, steps: StepSpec[]) {
    if (!steps.length) throw new BadRequestException('A workflow needs at least one step');
    if (steps.length > MAX_STEPS) throw new BadRequestException(`A workflow can have at most ${MAX_STEPS} steps`);
    const agents = await this.db.agent.findMany({
      where: { id: { in: steps.map((s) => s.agentId) }, organizationId },
      select: { id: true, name: true, status: true },
    });
    for (const s of steps) {
      const a = agents.find((x) => x.id === s.agentId);
      if (!a) throw new BadRequestException('A step uses an agent that does not exist');
      if (a.status === 'PAUSED' || a.status === 'RETIRED') throw new BadRequestException(`${a.name} is ${a.status.toLowerCase()} and cannot run a step`);
    }
    return agents;
  }

  async start(opts: {
    organizationId: string;
    userId: string;
    name: string;
    input: string;
    steps: StepSpec[];
    workflowId?: string;
    taskId?: string;
    preferredModelId?: string;
  }) {
    const agents = await this.validateSteps(opts.organizationId, opts.steps);
    const run = await this.db.workflowRun.create({
      data: {
        organizationId: opts.organizationId,
        userId: opts.userId,
        workflowId: opts.workflowId,
        taskId: opts.taskId,
        name: opts.name,
        input: opts.input,
        steps: {
          create: opts.steps.map((s, index) => ({
            index,
            agentId: s.agentId,
            agentName: agents.find((a) => a.id === s.agentId)!.name,
            name: s.name,
            instruction: s.instruction,
          })),
        },
      },
      include: { steps: { orderBy: { index: 'asc' } } },
    });
    await this.audit.log({
      organizationId: opts.organizationId, actorType: 'USER', actorId: opts.userId, action: 'workflow.run_started',
      entityType: 'workflow_run', entityId: run.id, meta: { name: run.name, steps: run.steps.map((s) => s.agentName), taskId: opts.taskId },
    });
    void this.execute(run.id, opts.preferredModelId);
    return run;
  }

  async cancel(organizationId: string, runId: string) {
    const run = await this.db.workflowRun.findFirst({ where: { id: runId, organizationId } });
    if (!run) throw new NotFoundException('Run not found');
    if (run.status !== 'RUNNING') throw new BadRequestException('This run is not running');
    await this.db.workflowRun.update({ where: { id: runId }, data: { cancelRequested: true } });
    return { ok: true, note: 'The run stops after the step that is working now.' };
  }

  private async execute(runId: string, preferredModelId?: string) {
    const run = await this.db.workflowRun.findUniqueOrThrow({ where: { id: runId }, include: { steps: { orderBy: { index: 'asc' } } } });
    const done: { name: string; agentName: string; output: string }[] = [];
    let lastMeta: unknown = null;
    let lastModel: string | null = null;

    for (const step of run.steps) {
      const fresh = await this.db.workflowRun.findUniqueOrThrow({ where: { id: runId }, select: { cancelRequested: true } });
      if (fresh.cancelRequested) return this.finish(runId, 'CANCELLED', 'Cancelled by a user.');

      await this.db.workflowRunStep.update({ where: { id: step.id }, data: { status: 'RUNNING', startedAt: new Date() } });
      try {
        if (!step.agentId) throw new Error('The agent for this step was deleted');
        const r = await this.runner.run({
          organizationId: run.organizationId,
          userId: run.userId,
          agentId: step.agentId,
          message: buildStepMessage(run.input, done, step, step.index, run.steps.length),
          preferredModelId,
          saveConversation: false,
          source: 'workflow',
        });
        await this.db.workflowRunStep.update({
          where: { id: step.id },
          data: { status: 'DONE', output: r.text, meta: r.meta as object, finishedAt: new Date() },
        });
        done.push({ name: step.name, agentName: step.agentName, output: r.text });
        lastMeta = r.meta;
        lastModel = r.model;
      } catch (e) {
        const message = ((e as Error).message ?? 'Unknown error').slice(0, 2000);
        await this.db.workflowRunStep.update({ where: { id: step.id }, data: { status: 'FAILED', error: message, finishedAt: new Date() } });
        return this.finish(runId, 'FAILED', `Step ${step.index + 1} (${step.name}) failed: ${message}`);
      }
    }
    return this.finish(runId, 'DONE', null, done.at(-1)?.output ?? '', lastMeta, lastModel);
  }

  /** Closes a run, skips steps that never ran, and reports back to the task that started it. */
  private async finish(runId: string, status: 'DONE' | 'FAILED' | 'CANCELLED', error: string | null, output?: string, meta?: unknown, model?: string | null) {
    const run = await this.db.workflowRun.update({
      where: { id: runId },
      data: { status, error, output, finishedAt: new Date() },
      include: { steps: { orderBy: { index: 'asc' } } },
    });
    await this.db.workflowRunStep.updateMany({ where: { runId, status: { in: ['PENDING', 'RUNNING'] } }, data: { status: 'SKIPPED' } });
    if (!run.taskId) return;

    let conversationId: string | null = null;
    const lastStep = run.steps.at(-1);
    if (status === 'DONE' && lastStep?.agentId) {
      // Save the final result as a chat with the last agent, so the person can follow up.
      const convo = await this.db.conversation.create({
        data: {
          organizationId: run.organizationId, agentId: lastStep.agentId, userId: run.userId,
          title: run.input.replace(/\s+/g, ' ').trim().slice(0, 80),
          messages: {
            create: [
              { role: 'user', content: run.input },
              { role: 'assistant', content: output ?? '', meta: (meta ?? undefined) as object | undefined, createdAt: new Date(Date.now() + 1) },
            ],
          },
        },
      });
      conversationId = convo.id;
    }
    await this.db.task.update({
      where: { id: run.taskId },
      data: {
        status: status === 'DONE' ? 'DONE' : 'FAILED',
        result: status === 'DONE' ? output : null,
        resultMeta: status === 'DONE' ? (meta as object) : undefined,
        answeredBy: model ?? null,
        error: status === 'DONE' ? null : error,
        conversationId,
        agentId: status === 'DONE' ? lastStep?.agentId ?? undefined : undefined,
        finishedAt: new Date(),
      },
    }).catch((e) => this.log.warn(`Could not update task ${run.taskId}: ${(e as Error).message}`));
  }
}
