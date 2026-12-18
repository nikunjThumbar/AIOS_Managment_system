import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AgentRunnerService } from '../agents/agent-runner.service.js';
import { AuditService } from '../audit/audit.js';
import { ApprovalService } from '../control/control.js';
import { RunStopped } from '../control/runs.js';

export interface StepSpec {
  agentId: string;
  name: string;
  instruction: string;
}

/** Earlier steps' work passed to the next agent is trimmed to stay inside free-tier token limits. */
const MAX_PREVIOUS_CHARS_EACH = 4_000;
const MAX_PREVIOUS_CHARS_TOTAL = 12_000;
export const MAX_STEPS = 8;

const trim = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n)}\n…[trimmed]` : s;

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
  const parts = [...previous]
    .reverse()
    .map((p) => {
      const text = trim(
        p.output,
        Math.max(500, Math.min(MAX_PREVIOUS_CHARS_EACH, budget)),
      );
      budget -= text.length;
      return `### Step ${previous.indexOf(p) + 1}: ${p.name} (${p.agentName})\n${text}`;
    })
    .reverse();

  return [
    '## Overall task',
    input,
    ...(parts.length ? ['', '## Work done so far by the team', ...parts] : []),
    '',
    `## Your job (step ${index + 1} of ${total}: ${step.name})`,
    step.instruction,
    index === total - 1
      ? "You are the final step: build on the team's work and deliver the complete final result for the person who asked."
      : "Build on the team's work above without repeating it. Produce only your part; the next specialist continues from it.",
  ].join('\n');
}

@Injectable()
export class WorkflowEngine implements OnModuleInit {
  private readonly log = new Logger('Workflows');
  /** The step working right now in each run, so Pause can stop it at once. */
  private readonly current = new Map<string, AbortController>();

  constructor(
    private readonly db: PrismaService,
    private readonly runner: AgentRunnerService,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalService,
  ) {}

  /**
   * Run state lives in the database, so nothing is lost on a restart: runs that were working are
   * paused (the interrupted step runs again on Resume), and waiting runs keep waiting for their approvals.
   */
  async onModuleInit() {
    const runs = await this.db.workflowRun.findMany({
      where: { status: 'RUNNING' },
      select: { id: true },
    });
    for (const r of runs) {
      await this.db.workflowRunStep.updateMany({
        where: { runId: r.id, status: 'RUNNING' },
        data: { status: 'PENDING', startedAt: null },
      });
      await this.setPaused(
        r.id,
        'PAUSED',
        'Interrupted by a server restart. Press Resume to continue where it stopped.',
      );
    }
    if (runs.length)
      this.log.warn(
        `Paused ${runs.length} workflow run(s) interrupted by the restart`,
      );
    this.approvals.onDecided((a) =>
      this.afterDecision(a).catch((e) =>
        this.log.error(`After approval ${a.id}: ${(e as Error).message}`),
      ),
    );
  }

  private setPaused(
    runId: string,
    status: 'PAUSED' | 'WAITING',
    reason: string,
  ) {
    return this.db.workflowRun.update({
      where: { id: runId },
      data: { status, pausedReason: reason, pauseRequested: false },
    });
  }

  private async run(organizationId: string, runId: string) {
    const run = await this.db.workflowRun.findFirst({
      where: { id: runId, organizationId },
    });
    if (!run) throw new NotFoundException('Run not found');
    return run;
  }

  /** Pause now: the working step is stopped and runs again from the start on Resume. */
  async pause(organizationId: string, runId: string) {
    const run = await this.run(organizationId, runId);
    if (run.status !== 'RUNNING')
      throw new ConflictException('Only a running workflow can be paused');
    await this.db.workflowRun.update({
      where: { id: runId },
      data: { pauseRequested: true },
    });
    this.current.get(runId)?.abort(new RunStopped('Paused by a person'));
    return { ok: true };
  }

  async resume(organizationId: string, runId: string) {
    const run = await this.run(organizationId, runId);
    if (run.status !== 'PAUSED' && run.status !== 'WAITING')
      throw new ConflictException(
        'Only a paused or waiting workflow can be resumed',
      );
    const waiting = await this.db.approval.count({
      where: { workflowRunId: runId, status: 'PENDING' },
    });
    if (waiting)
      throw new ConflictException(
        `Still waiting for ${waiting} approval(s) in the Control Center`,
      );
    const org = await this.db.organization.findUnique({
      where: { id: organizationId },
      select: { haltedAt: true },
    });
    if (org?.haltedAt)
      throw new ConflictException(
        'All agents are stopped (kill switch). Resume them in the Control Center first.',
      );
    await this.db.workflowRun.update({
      where: { id: runId },
      data: {
        status: 'RUNNING',
        pausedReason: null,
        pauseRequested: false,
        cancelRequested: false,
      },
    });
    void this.execute(runId);
    return { ok: true };
  }

  /** While a run is paused or waiting, a person may correct a finished step's output; later steps use the edited text. */
  async editStep(
    organizationId: string,
    runId: string,
    stepId: string,
    output: string,
  ) {
    const run = await this.run(organizationId, runId);
    if (run.status !== 'PAUSED' && run.status !== 'WAITING')
      throw new ConflictException('Pause the workflow before editing a step');
    const step = await this.db.workflowRunStep.findFirst({
      where: { id: stepId, runId },
    });
    if (!step) throw new NotFoundException('Step not found');
    if (step.status !== 'DONE')
      throw new ConflictException('Only finished steps can be edited');
    return this.db.workflowRunStep.update({
      where: { id: stepId },
      data: {
        output,
        meta: { ...((step.meta as object) ?? {}), editedByPerson: true },
      },
    });
  }

  /** An approval asked for by a workflow step was decided: record the outcome on the step and continue when nothing else waits. */
  private async afterDecision(a: {
    id: string;
    workflowRunId: string | null;
    stepId: string | null;
    summary: string;
    status: string;
    result: unknown;
    error: string | null;
    note: string | null;
  }) {
    if (!a.workflowRunId) return;
    if (a.stepId) {
      const step = await this.db.workflowRunStep.findUnique({
        where: { id: a.stepId },
      });
      const outcome =
        a.status === 'DONE'
          ? `approved and done. Result: ${JSON.stringify(a.result).slice(0, 2000)}`
          : a.status === 'REJECTED'
            ? `rejected by a person${a.note ? ` (note: ${a.note})` : ''}. It did not happen.`
            : `approved, but it failed: ${a.error}`;
      if (step)
        await this.db.workflowRunStep.update({
          where: { id: step.id },
          data: {
            output: `${step.output ?? ''}\n\n---\nApproval: ${a.summary} → ${outcome}`,
          },
        });
    }
    const run = await this.db.workflowRun.findUnique({
      where: { id: a.workflowRunId },
    });
    if (run?.status !== 'WAITING') return;
    const stillWaiting = await this.db.approval.count({
      where: { workflowRunId: run.id, status: 'PENDING' },
    });
    if (stillWaiting) return;
    const org = await this.db.organization.findUnique({
      where: { id: run.organizationId },
      select: { haltedAt: true },
    });
    if (org?.haltedAt)
      return this.setPaused(
        run.id,
        'PAUSED',
        'Approvals are decided, but all agents are stopped (kill switch). Resume when it is off.',
      );
    await this.db.workflowRun.update({
      where: { id: run.id },
      data: { status: 'RUNNING', pausedReason: null },
    });
    void this.execute(run.id);
  }

  /** Checks that every step's agent exists in the organization and can take work. */
  async validateSteps(organizationId: string, steps: StepSpec[]) {
    if (!steps.length)
      throw new BadRequestException('A workflow needs at least one step');
    if (steps.length > MAX_STEPS)
      throw new BadRequestException(
        `A workflow can have at most ${MAX_STEPS} steps`,
      );
    const agents = await this.db.agent.findMany({
      where: { id: { in: steps.map((s) => s.agentId) }, organizationId },
      select: { id: true, name: true, status: true },
    });
    for (const s of steps) {
      const a = agents.find((x) => x.id === s.agentId);
      if (!a)
        throw new BadRequestException(
          'A step uses an agent that does not exist',
        );
      if (a.status === 'PAUSED' || a.status === 'RETIRED')
        throw new BadRequestException(
          `${a.name} is ${a.status.toLowerCase()} and cannot run a step`,
        );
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
      organizationId: opts.organizationId,
      actorType: 'USER',
      actorId: opts.userId,
      action: 'workflow.run_started',
      entityType: 'workflow_run',
      entityId: run.id,
      meta: {
        name: run.name,
        steps: run.steps.map((s) => s.agentName),
        taskId: opts.taskId,
      },
    });
    void this.execute(run.id, opts.preferredModelId);
    return run;
  }

  async cancel(organizationId: string, runId: string) {
    const run = await this.run(organizationId, runId);
    if (run.status === 'PAUSED' || run.status === 'WAITING') {
      await this.finish(runId, 'CANCELLED', 'Cancelled by a user.');
      return { ok: true };
    }
    if (run.status !== 'RUNNING')
      throw new BadRequestException('This run is not running');
    await this.db.workflowRun.update({
      where: { id: runId },
      data: { cancelRequested: true },
    });
    return {
      ok: true,
      note: 'The run stops after the step that is working now.',
    };
  }

  private async execute(runId: string, preferredModelId?: string) {
    const run = await this.db.workflowRun.findUniqueOrThrow({
      where: { id: runId },
      include: { steps: { orderBy: { index: 'asc' } } },
    });
    // On resume, finished steps (possibly edited by a person) are the team's work so far.
    const finished = run.steps.filter((s) => s.status === 'DONE');
    const done: { name: string; agentName: string; output: string }[] =
      finished.map((s) => ({
        name: s.name,
        agentName: s.agentName,
        output: s.output ?? '',
      }));
    let lastMeta: unknown = finished.at(-1)?.meta ?? null;
    let lastModel: string | null =
      (finished.at(-1)?.meta as { model?: string } | null)?.model ?? null;

    for (const step of run.steps.filter((s) => s.status === 'PENDING')) {
      const fresh = await this.db.workflowRun.findUniqueOrThrow({
        where: { id: runId },
        select: { cancelRequested: true, pauseRequested: true },
      });
      if (fresh.cancelRequested)
        return this.finish(runId, 'CANCELLED', 'Cancelled by a user.');
      if (fresh.pauseRequested)
        return this.setPaused(
          runId,
          'PAUSED',
          `Paused by a person before step ${step.index + 1}.`,
        );

      await this.db.workflowRunStep.update({
        where: { id: step.id },
        data: { status: 'RUNNING', startedAt: new Date() },
      });
      const stop = new AbortController();
      this.current.set(runId, stop);
      try {
        if (!step.agentId)
          throw new Error('The agent for this step was deleted');
        const r = await this.runner.run({
          organizationId: run.organizationId,
          userId: run.userId,
          agentId: step.agentId,
          message: buildStepMessage(
            run.input,
            done,
            step,
            step.index,
            run.steps.length,
          ),
          preferredModelId,
          saveConversation: false,
          source: 'workflow',
          abortSignal: stop.signal,
          workflow: { runId, stepId: step.id },
        });
        await this.db.workflowRunStep.update({
          where: { id: step.id },
          data: {
            status: 'DONE',
            output: r.text,
            meta: r.meta as object,
            finishedAt: new Date(),
          },
        });
        done.push({
          name: step.name,
          agentName: step.agentName,
          output: r.text,
        });
        lastMeta = r.meta;
        lastModel = r.model;
      } catch (e) {
        if (
          stop.signal.aborted &&
          (await this.db.workflowRun.findUnique({ where: { id: runId } }))
            ?.pauseRequested
        ) {
          await this.db.workflowRunStep.update({
            where: { id: step.id },
            data: { status: 'PENDING', startedAt: null },
          });
          return this.setPaused(
            runId,
            'PAUSED',
            `Paused by a person during step ${step.index + 1}; it runs again on Resume.`,
          );
        }
        const message = ((e as Error).message ?? 'Unknown error').slice(
          0,
          2000,
        );
        await this.db.workflowRunStep.update({
          where: { id: step.id },
          data: { status: 'FAILED', error: message, finishedAt: new Date() },
        });
        return this.finish(
          runId,
          'FAILED',
          `Step ${step.index + 1} (${step.name}) failed: ${message}`,
        );
      } finally {
        this.current.delete(runId);
      }
      // The step asked for risky actions: the workflow waits here until a person decides, then continues on its own.
      const pending = await this.db.approval.findMany({
        where: { stepId: step.id, status: 'PENDING' },
        select: { summary: true },
      });
      if (pending.length)
        return this.setPaused(
          runId,
          'WAITING',
          `Waiting for approval in the Control Center: ${pending.map((p) => p.summary).join('; ')}`,
        );
    }
    return this.finish(
      runId,
      'DONE',
      null,
      done.at(-1)?.output ?? '',
      lastMeta,
      lastModel,
    );
  }

  /** Closes a run, skips steps that never ran, and reports back to the task that started it. */
  private async finish(
    runId: string,
    status: 'DONE' | 'FAILED' | 'CANCELLED',
    error: string | null,
    output?: string,
    meta?: unknown,
    model?: string | null,
  ) {
    const run = await this.db.workflowRun.update({
      where: { id: runId },
      data: {
        status,
        error,
        output,
        finishedAt: new Date(),
        pausedReason: null,
      },
      include: { steps: { orderBy: { index: 'asc' } } },
    });
    await this.db.workflowRunStep.updateMany({
      where: { runId, status: { in: ['PENDING', 'RUNNING'] } },
      data: { status: 'SKIPPED' },
    });
    if (!run.taskId) return;

    let conversationId: string | null = null;
    const lastStep = run.steps.at(-1);
    if (status === 'DONE' && lastStep?.agentId) {
      // Save the final result as a chat with the last agent, so the person can follow up.
      const convo = await this.db.conversation.create({
        data: {
          organizationId: run.organizationId,
          agentId: lastStep.agentId,
          userId: run.userId,
          title: run.input.replace(/\s+/g, ' ').trim().slice(0, 80),
          messages: {
            create: [
              { role: 'user', content: run.input },
              {
                role: 'assistant',
                content: output ?? '',
                meta: (meta ?? undefined) as object | undefined,
                createdAt: new Date(Date.now() + 1),
              },
            ],
          },
        },
      });
      conversationId = convo.id;
    }
    await this.db.task
      .update({
        where: { id: run.taskId },
        data: {
          status: status === 'DONE' ? 'DONE' : 'FAILED',
          result: status === 'DONE' ? output : null,
          resultMeta: status === 'DONE' ? (meta as object) : undefined,
          answeredBy: model ?? null,
          error: status === 'DONE' ? null : error,
          conversationId,
          agentId:
            status === 'DONE' ? (lastStep?.agentId ?? undefined) : undefined,
          finishedAt: new Date(),
        },
      })
      .catch((e) =>
        this.log.warn(
          `Could not update task ${run.taskId}: ${(e as Error).message}`,
        ),
      );
  }
}
