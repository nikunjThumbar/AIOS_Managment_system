import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';
import { EvaluationService } from './../src/evaluations/evaluations.service.js';
import { PrismaService } from './../src/prisma/prisma.service.js';

const stamp = Date.now();

describe('Phase 5: test sets, AI judge, regressions and the hard budget stop (e2e)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let evals: EvaluationService;
  const client = () => request.agent(app.getHttpServer());
  let owner: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let modelId: string;
  let agentId: string;
  let orgId: string;

  const finished = async (runId: string) => {
    await evals.idle();
    return (await owner.get(`/api/evaluations/runs/${runId}`).expect(200)).body;
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.init();
    db = app.get(PrismaService);
    evals = app.get(EvaluationService);
    owner = client();
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: `ev-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Evals',
      })
      .expect(201);
    orgId = (
      await db.membership.findFirstOrThrow({
        where: { user: { email: `ev-${stamp}@test.local` } },
      })
    ).organizationId;
    const provider = await owner
      .post('/api/providers')
      .send({ name: 'Mock', type: 'mock' })
      .expect(201);
    await owner
      .post(`/api/providers/${provider.body.id}/sync-models`)
      .expect(201);
    modelId = (await owner.get('/api/models').expect(200)).body[0].id;
    agentId = (
      await owner
        .post('/api/agents')
        .send({
          name: 'Quiz bot',
          role: 'answers questions',
          instructions: 'Answer.',
          aiModelId: modelId,
        })
        .expect(201)
    ).body.id;
    await owner
      .post('/api/organization/members')
      .send({
        email: `evv-${stamp}@test.local`,
        name: 'Viewer',
        password: 'member-pass-1',
        role: 'VIEWER',
      })
      .expect(201);
    viewer = client();
    await viewer
      .post('/api/auth/login')
      .send({ email: `evv-${stamp}@test.local`, password: 'member-pass-1' })
      .expect(200);
  }, 60_000);
  afterAll(() => app.close());

  it('creates, edits and validates test sets; viewers can only look', async () => {
    const body = {
      agentId,
      name: 'Basics',
      cases: [
        { prompt: 'What colour is the sky? Say blue.', expectation: 'blue' },
        { prompt: 'Name a fruit: banana', expectation: 'banana' },
        { prompt: 'Say purple', expectation: 'orange' },
      ],
    };
    const set = (
      await owner.post('/api/evaluations/test-sets').send(body).expect(201)
    ).body;
    expect(set.cases).toHaveLength(3);
    await owner.post('/api/evaluations/test-sets').send(body).expect(409);
    await owner
      .post('/api/evaluations/test-sets')
      .send({ ...body, name: 'Empty', cases: [] })
      .expect(400);
    await owner
      .post('/api/evaluations/test-sets')
      .send({
        ...body,
        name: 'Blank',
        cases: [{ prompt: 'ok?', expectation: '  ' }],
      })
      .expect(400);
    await owner
      .post('/api/evaluations/test-sets')
      .send({
        ...body,
        name: 'Many',
        cases: Array.from({ length: 21 }, () => ({
          prompt: 'q?',
          expectation: 'a',
        })),
      })
      .expect(400);
    await owner
      .post('/api/evaluations/test-sets')
      .send({ ...body, name: 'Nobody', agentId: 'nope' })
      .expect(404);
    await viewer
      .post('/api/evaluations/test-sets')
      .send({ ...body, name: 'Sneaky' })
      .expect(403);
    await viewer
      .post(`/api/evaluations/test-sets/${set.id}/run`)
      .send({})
      .expect(403);
    expect(
      (
        await viewer
          .get(`/api/evaluations/test-sets?agentId=${agentId}`)
          .expect(200)
      ).body[0],
    ).toMatchObject({ name: 'Basics', _count: { cases: 3 } });
    const renamed = (
      await owner
        .patch(`/api/evaluations/test-sets/${set.id}`)
        .send({ name: 'Basics 2' })
        .expect(200)
    ).body;
    expect(renamed.name).toBe('Basics 2');
    expect(renamed.cases).toHaveLength(3);
  });

  it('runs a test set through the agent, scores each answer with the judge and flags regressions', async () => {
    const set = (
      await owner
        .get(`/api/evaluations/test-sets?agentId=${agentId}`)
        .expect(200)
    ).body[0];
    // Two starts at the very same moment: only one may begin.
    const user = await db.user.findFirstOrThrow({
      where: { email: `ev-${stamp}@test.local` },
    });
    const both = await Promise.allSettled([
      evals.start(orgId, user.id, set.id, {}),
      evals.start(orgId, user.id, set.id, {}),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const started = (
      both.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{
        id: string;
        status: string;
      }>
    ).value;
    expect(started.status).toBe('running');
    const first = await finished(started.id);
    expect(first.status).toBe('done');
    expect(first.results.map((r: { score: number }) => r.score)).toEqual([
      5, 5, 2,
    ]);
    expect(first.results[0]).toMatchObject({
      passed: true,
      reason: expect.any(String),
      answer: expect.stringContaining('blue'),
    });
    expect(first.results[2].passed).toBe(false);
    expect(first.passRate).toBeCloseTo(2 / 3);
    expect(first.avgScore).toBeCloseTo(4);
    expect(first.previous).toBeNull();

    // Evaluation runs are not saved as chats.
    expect(
      await db.conversation.count({ where: { organizationId: orgId } }),
    ).toBe(0);
    // But they are counted in the cost records.
    expect(
      await db.modelCall.count({
        where: { organizationId: orgId, source: 'eval' },
      }),
    ).toBeGreaterThanOrEqual(6);

    // Change what the first question must contain: the same answer now scores lower.
    await owner
      .patch(`/api/evaluations/test-sets/${set.id}`)
      .send({
        cases: [
          { prompt: 'What colour is the sky? Say blue.', expectation: 'green' },
          { prompt: 'Name a fruit: banana', expectation: 'banana' },
        ],
      })
      .expect(200);
    const second = await finished(
      (
        await owner
          .post(`/api/evaluations/test-sets/${set.id}/run`)
          .send({})
          .expect(201)
      ).body.id,
    );
    expect(second.results.map((r: { score: number }) => r.score)).toEqual([
      2, 5,
    ]);
    expect(second.previous).toMatchObject({ id: first.id });
    expect(second.results[0]).toMatchObject({
      previousScore: 5,
      regressed: true,
    });
    expect(second.results[1]).toMatchObject({
      previousScore: 5,
      regressed: false,
    });
    expect(second.regressions).toBe(1);
    expect(second.change).toBeLessThan(0);
    const detail = (
      await owner.get(`/api/evaluations/test-sets/${set.id}`).expect(200)
    ).body;
    expect(detail.runs).toHaveLength(2);

    await owner
      .post(`/api/evaluations/test-sets/${set.id}/run`)
      .send({ judgeModelId: 'nope' })
      .expect(400);
    await owner.get('/api/evaluations/runs/nope').expect(404);
    await owner.delete(`/api/evaluations/test-sets/${set.id}`).expect(200);
    await owner.get(`/api/evaluations/runs/${first.id}`).expect(404);
  });

  it('keeps test sets and results inside the workspace', async () => {
    const set = (
      await owner
        .post('/api/evaluations/test-sets')
        .send({
          agentId,
          name: 'Private',
          cases: [{ prompt: 'hello there', expectation: 'hello' }],
        })
        .expect(201)
    ).body;
    const run = await finished(
      (
        await owner
          .post(`/api/evaluations/test-sets/${set.id}/run`)
          .send({})
          .expect(201)
      ).body.id,
    );
    const other = client();
    await other
      .post('/api/auth/register')
      .send({
        name: 'Other',
        email: `ev-o-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Other',
      })
      .expect(201);
    expect(
      (await other.get('/api/evaluations/test-sets').expect(200)).body,
    ).toEqual([]);
    await other.get(`/api/evaluations/test-sets/${set.id}`).expect(404);
    await other.get(`/api/evaluations/runs/${run.id}`).expect(404);
    await other
      .post(`/api/evaluations/test-sets/${set.id}/run`)
      .send({})
      .expect(404);
    await other.delete(`/api/evaluations/test-sets/${set.id}`).expect(404);
  });

  it('a failing agent shows as errors in the results, not a crashed run', async () => {
    const set = (
      await owner
        .post('/api/evaluations/test-sets')
        .send({
          agentId,
          name: 'Halted',
          cases: [{ prompt: 'hello again', expectation: 'hello' }],
        })
        .expect(201)
    ).body;
    await db.organization.update({
      where: { id: orgId },
      data: { haltedAt: new Date() },
    });
    const run = await finished(
      (
        await owner
          .post(`/api/evaluations/test-sets/${set.id}/run`)
          .send({})
          .expect(201)
      ).body.id,
    );
    await db.organization.update({
      where: { id: orgId },
      data: { haltedAt: null },
    });
    expect(run.status).toBe('done');
    expect(run.results[0]).toMatchObject({
      score: null,
      passed: false,
      error: expect.stringContaining('kill switch'),
    });
    expect(run.passRate).toBe(0);
    expect(run.avgScore).toBeNull();
  });

  it('hard budget stop refuses new runs once the budget is used up, and can be switched off', async () => {
    await db.modelCall.create({
      data: {
        organizationId: orgId,
        aiModelId: modelId,
        source: 'test',
        status: 'ok',
        costUsd: 5,
      },
    });
    await viewer
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 1, hardStop: true })
      .expect(403);
    // A soft budget only warns.
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 1 })
      .expect(200);
    await owner
      .post(`/api/agents/${agentId}/run`)
      .send({ message: 'still works' })
      .expect(201);
    const on = (
      await owner
        .put('/api/cost/budget')
        .send({ monthlyBudgetUsd: 1, hardStop: true })
        .expect(200)
    ).body;
    expect(on.hardStop).toBe(true);
    const refused = await owner
      .post(`/api/agents/${agentId}/run`)
      .send({ message: 'blocked now' })
      .expect(409);
    expect(refused.body.message).toMatch(/budget.*used up/);
    // Raising the budget, or removing the stop, lets agents work again.
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 1000, hardStop: true })
      .expect(200);
    await owner
      .post(`/api/agents/${agentId}/run`)
      .send({ message: 'room again' })
      .expect(201);
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 1, hardStop: false })
      .expect(200);
    await owner
      .post(`/api/agents/${agentId}/run`)
      .send({ message: 'stop is off' })
      .expect(201);
    // Removing the budget removes the stop with it.
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 1, hardStop: true })
      .expect(200);
    expect(
      (
        await owner
          .put('/api/cost/budget')
          .send({ monthlyBudgetUsd: null, hardStop: true })
          .expect(200)
      ).body.hardStop,
    ).toBe(false);
  });
});
