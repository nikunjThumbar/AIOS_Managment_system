import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { AgentRunnerService } from '../agents/agent-runner.service.js';
import { GatewayService } from '../models/gateway.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { JUDGE_SYSTEM, PASS_SCORE, judgePrompt, parseJudge } from './judge.js';

export const MAX_CASES = 20;
export interface CaseInput {
  prompt: string;
  expectation: string;
}

@Injectable()
export class EvaluationService implements OnModuleInit {
  private readonly log = new Logger('Evaluations');
  private readonly running = new Set<string>();

  constructor(
    private readonly db: PrismaService,
    private readonly runner: AgentRunnerService,
    private readonly gateway: GatewayService,
  ) {}

  /** A restart interrupts any evaluation that was running; say so instead of leaving it "running" forever. */
  async onModuleInit() {
    await this.db.evalRun.updateMany({
      where: { status: 'running' },
      data: {
        status: 'failed',
        error: 'AIOS restarted while this was running',
        finishedAt: new Date(),
      },
    });
  }

  private cleanCases(cases: CaseInput[]) {
    if (!cases.length)
      throw new BadRequestException('Add at least one question');
    if (cases.length > MAX_CASES)
      throw new BadRequestException(
        `A test set can hold at most ${MAX_CASES} questions`,
      );
    return cases.map((c, i) => {
      const prompt = c.prompt.trim();
      const expectation = c.expectation.trim();
      if (prompt.length < 2)
        throw new BadRequestException(`Question ${i + 1} is empty`);
      if (expectation.length < 2)
        throw new BadRequestException(
          `Question ${i + 1} needs a description of what a good answer contains`,
        );
      return {
        position: i,
        prompt: prompt.slice(0, 2000),
        expectation: expectation.slice(0, 1000),
      };
    });
  }

  list(organizationId: string, agentId?: string) {
    return this.db.testSet.findMany({
      where: { organizationId, ...(agentId && { agentId }) },
      orderBy: { name: 'asc' },
      include: {
        agent: { select: { name: true } },
        _count: { select: { cases: true } },
        runs: {
          orderBy: { startedAt: 'desc' },
          take: 1,
          select: {
            id: true,
            status: true,
            avgScore: true,
            passRate: true,
            versionNumber: true,
            startedAt: true,
          },
        },
      },
    });
  }

  async get(organizationId: string, id: string) {
    const set = await this.db.testSet.findFirst({
      where: { id, organizationId },
      include: {
        agent: { select: { id: true, name: true } },
        cases: { orderBy: { position: 'asc' } },
        runs: {
          orderBy: { startedAt: 'desc' },
          take: 20,
          select: {
            id: true,
            status: true,
            avgScore: true,
            passRate: true,
            versionNumber: true,
            costUsd: true,
            startedAt: true,
            finishedAt: true,
            error: true,
          },
        },
      },
    });
    if (!set) throw new NotFoundException('Test set not found');
    return set;
  }

  async create(
    organizationId: string,
    userId: string,
    input: { agentId: string; name: string; cases: CaseInput[] },
  ) {
    const agent = await this.db.agent.findFirst({
      where: { id: input.agentId, organizationId },
      select: { id: true },
    });
    if (!agent) throw new NotFoundException('Agent not found');
    const cases = this.cleanCases(input.cases);
    try {
      return await this.db.testSet.create({
        data: {
          organizationId,
          agentId: agent.id,
          name: input.name,
          createdById: userId,
          cases: { create: cases },
        },
        include: { cases: { orderBy: { position: 'asc' } } },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002')
        throw new ConflictException(
          'This agent already has a test set with that name',
        );
      throw e;
    }
  }

  async update(
    organizationId: string,
    id: string,
    input: { name?: string; cases?: CaseInput[] },
  ) {
    await this.get(organizationId, id);
    const cases = input.cases && this.cleanCases(input.cases);
    try {
      await this.db.$transaction(async (tx) => {
        if (input.name)
          await tx.testSet.update({
            where: { id },
            data: { name: input.name },
          });
        if (cases) {
          await tx.testCase.deleteMany({ where: { testSetId: id } });
          await tx.testCase.createMany({
            data: cases.map((c) => ({ ...c, testSetId: id })),
          });
        }
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002')
        throw new ConflictException(
          'This agent already has a test set with that name',
        );
      throw e;
    }
    return this.get(organizationId, id);
  }

  async remove(organizationId: string, id: string) {
    const set = await this.get(organizationId, id);
    if (this.running.has(id))
      throw new ConflictException('An evaluation is running on this test set');
    await this.db.testSet.delete({ where: { id } });
    return set;
  }

  /** Starts an evaluation and returns at once; the run finishes in the background. */
  async start(
    organizationId: string,
    userId: string,
    id: string,
    opts: { judgeModelId?: string; versionId?: string },
  ) {
    // Claim the slot before anything else is awaited, so two clicks at once cannot both start.
    if (this.running.has(id))
      throw new ConflictException('This test set is already being evaluated');
    this.running.add(id);
    let launched = false;
    try {
      const set = await this.get(organizationId, id);
      const agent = await this.db.agent.findFirstOrThrow({
        where: { id: set.agent.id },
        select: { currentVersionId: true },
      });
      const version = await this.db.agentVersion.findFirst({
        where: {
          id: opts.versionId ?? agent.currentVersionId ?? '',
          agentId: set.agent.id,
        },
        select: { id: true, version: true, aiModelId: true },
      });
      if (!version) throw new NotFoundException('Version not found');
      const judge = await this.db.aiModel.findFirst({
        where: {
          id: opts.judgeModelId ?? version.aiModelId,
          organizationId,
          enabled: true,
        },
      });
      if (!judge)
        throw new BadRequestException(
          'The judge model was not found or is disabled',
        );
      const run = await this.db.evalRun.create({
        data: {
          organizationId,
          testSetId: id,
          versionNumber: version.version,
          judgeModelId: judge.id,
          agentModelId: version.aiModelId,
          status: 'running',
          startedById: userId,
        },
      });
      launched = true;
      void this.execute(run.id, {
        organizationId,
        userId,
        agentId: set.agent.id,
        versionId: version.id,
        judgeModelId: judge.id,
        cases: set.cases,
      }).finally(() => this.running.delete(id));
      return run;
    } finally {
      if (!launched) this.running.delete(id);
    }
  }

  /** Waits for a run started with `start` (used by tests and shutdown). */
  async idle() {
    while (this.running.size) await new Promise((r) => setTimeout(r, 25));
  }

  private async execute(
    runId: string,
    c: {
      organizationId: string;
      userId: string;
      agentId: string;
      versionId: string;
      judgeModelId: string;
      cases: {
        id: string;
        position: number;
        prompt: string;
        expectation: string;
      }[];
    },
  ) {
    let total = 0;
    try {
      for (const tc of c.cases) {
        const row = {
          runId,
          caseId: tc.id,
          position: tc.position,
          prompt: tc.prompt,
          expectation: tc.expectation,
        };
        try {
          const answer = await this.runner.run({
            organizationId: c.organizationId,
            userId: c.userId,
            agentId: c.agentId,
            versionId: c.versionId,
            message: tc.prompt,
            saveConversation: false,
            source: 'eval',
          });
          let cost = answer.costUsd ?? 0;
          let verdict: { score: number; reason: string } | null = null;
          let judgeError: string | undefined;
          try {
            const judged = await this.gateway.generate({
              organizationId: c.organizationId,
              aiModelId: c.judgeModelId,
              system: JUDGE_SYSTEM,
              messages: [
                {
                  role: 'user',
                  content: judgePrompt(tc.prompt, tc.expectation, answer.text),
                },
              ],
              temperature: 0,
              maxOutputTokens: 300,
              userId: c.userId,
              source: 'eval',
            });
            cost += judged.costUsd ?? 0;
            verdict = parseJudge(judged.text);
            if (!verdict)
              judgeError = 'The judge did not give a readable score';
          } catch (e) {
            judgeError = `Judge failed: ${(e as Error).message}`.slice(0, 300);
          }
          total += cost;
          await this.db.evalResult.create({
            data: {
              ...row,
              answer: answer.text.slice(0, 8000),
              score: verdict?.score ?? null,
              reason: verdict?.reason,
              passed: !!verdict && verdict.score >= PASS_SCORE,
              costUsd: cost,
              latencyMs: answer.latencyMs ?? 0,
              error: judgeError,
            },
          });
        } catch (e) {
          await this.db.evalResult.create({
            data: {
              ...row,
              passed: false,
              error: (e as Error).message.slice(0, 300),
            },
          });
        }
      }
      const results = await this.db.evalResult.findMany({ where: { runId } });
      const scored = results.filter((r) => r.score !== null);
      await this.db.evalRun.update({
        where: { id: runId },
        data: {
          status: 'done',
          finishedAt: new Date(),
          costUsd: total,
          avgScore: scored.length
            ? scored.reduce((s, r) => s + (r.score ?? 0), 0) / scored.length
            : null,
          passRate: results.length
            ? results.filter((r) => r.passed).length / results.length
            : null,
        },
      });
    } catch (e) {
      this.log.error(`Evaluation ${runId} failed: ${(e as Error).message}`);
      await this.db.evalRun.update({
        where: { id: runId },
        data: {
          status: 'failed',
          error: (e as Error).message.slice(0, 300),
          finishedAt: new Date(),
          costUsd: total,
        },
      });
    }
  }

  /** A run with its answers, compared with the run before it so regressions stand out. */
  async run(organizationId: string, id: string) {
    const run = await this.db.evalRun.findFirst({
      where: { id, organizationId },
      include: {
        results: { orderBy: { position: 'asc' } },
        testSet: {
          select: {
            id: true,
            name: true,
            agent: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!run) throw new NotFoundException('Evaluation not found');
    const previous = await this.db.evalRun.findFirst({
      where: {
        testSetId: run.testSetId,
        status: 'done',
        startedAt: { lt: run.startedAt },
      },
      orderBy: { startedAt: 'desc' },
      include: { results: true },
    });
    const before = new Map(previous?.results.map((r) => [r.prompt, r.score]));
    const results = run.results.map((r) => {
      const prev = before.get(r.prompt) ?? null;
      return {
        ...r,
        previousScore: prev,
        regressed: prev !== null && r.score !== null && r.score <= prev - 1,
      };
    });
    const regressions = results.filter((r) => r.regressed).length;
    return {
      ...run,
      results,
      regressions,
      previous: previous && {
        id: previous.id,
        versionNumber: previous.versionNumber,
        avgScore: previous.avgScore,
        passRate: previous.passRate,
      },
      change:
        previous && run.avgScore !== null && previous.avgScore !== null
          ? run.avgScore - previous.avgScore
          : null,
    };
  }
}
