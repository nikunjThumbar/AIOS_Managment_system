import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';

const stamp = Date.now();

describe('Phase 5: monitoring, ratings, budget and alerts (e2e)', () => {
  let app: INestApplication;
  let db: PrismaService;
  const client = () => request.agent(app.getHttpServer());
  let owner: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let orgId: string;
  let modelId: string;
  let agentId: string;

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
    owner = client();
    const reg = await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: `mon-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Monitoring',
      })
      .expect(201);
    orgId = (
      await db.membership.findFirstOrThrow({
        where: { user: { email: `mon-${stamp}@test.local` } },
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
          name: 'Support bot',
          role: 'support',
          instructions: 'Help.',
          aiModelId: modelId,
        })
        .expect(201)
    ).body.id;
    await owner
      .post('/api/organization/members')
      .send({
        email: `monv-${stamp}@test.local`,
        name: 'Viewer',
        password: 'member-pass-1',
        role: 'VIEWER',
      })
      .expect(201);
    viewer = client();
    await viewer
      .post('/api/auth/login')
      .send({ email: `monv-${stamp}@test.local`, password: 'member-pass-1' })
      .expect(200);
  }, 60_000);
  afterAll(() => app.close());

  const addCalls = (
    n: number,
    status: 'ok' | 'error',
    createdAt: Date,
    costUsd = 0.01,
    error?: string,
  ) =>
    db.modelCall.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        organizationId: orgId,
        aiModelId: modelId,
        agentId,
        source: 'test',
        status,
        error: status === 'error' ? (error ?? 'Rate limited') : null,
        costUsd,
        latencyMs: 100 + i * 10,
        inputTokens: 10,
        outputTokens: 20,
        createdAt,
      })),
    });

  it('rates replies, checks roles and clears a rating', async () => {
    const run = (
      await owner
        .post(`/api/agents/${agentId}/run`)
        .send({ message: 'hello' })
        .expect(201)
    ).body;
    expect(run.messageId).toEqual(expect.any(String));
    await owner
      .post(`/api/conversations/messages/${run.messageId}/rating`)
      .send({ rating: 1 })
      .expect(201);
    await viewer
      .post(`/api/conversations/messages/${run.messageId}/rating`)
      .send({ rating: -1 })
      .expect(403);
    await owner
      .post(`/api/conversations/messages/${run.messageId}/rating`)
      .send({ rating: 5 })
      .expect(400);
    await owner
      .post('/api/conversations/messages/nope/rating')
      .send({ rating: 1 })
      .expect(404);
    const convo = (
      await owner.get(`/api/conversations/${run.conversationId}`).expect(200)
    ).body;
    expect(
      convo.messages.find((m: { id: string }) => m.id === run.messageId).rating,
    ).toBe(1);
    expect(
      (await owner.get('/api/monitoring/overview?days=7').expect(200)).body
        .totals.thumbsUp,
    ).toBe(1);
    await owner
      .post(`/api/conversations/messages/${run.messageId}/rating`)
      .send({ rating: 0 })
      .expect(201);
    expect(
      (await owner.get('/api/monitoring/overview?days=7').expect(200)).body
        .totals.thumbsUp,
    ).toBe(0);
  });

  it('summarises performance per day, agent and model', async () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 864e5);
    await addCalls(8, 'ok', twoDaysAgo, 0.02);
    await addCalls(2, 'error', twoDaysAgo, 0, 'Quota exceeded');
    const o = (await owner.get('/api/monitoring/overview?days=7').expect(200))
      .body;
    expect(o.daily).toHaveLength(7);
    expect(o.totals.calls).toBeGreaterThanOrEqual(10);
    const agent = o.byAgent.find(
      (a: { agentId: string }) => a.agentId === agentId,
    );
    expect(agent).toMatchObject({ name: 'Support bot', errors: 2 });
    expect(agent.successRate).toBeLessThan(1);
    expect(agent.p95LatencyMs).toBeGreaterThanOrEqual(agent.avgLatencyMs);
    expect(o.topErrors[0]).toEqual({ message: 'Quota exceeded', count: 2 });
    expect(o.byModel[0].calls).toBeGreaterThan(0);
    const day = o.daily.find(
      (d: { date: string }) => d.date === twoDaysAgo.toISOString().slice(0, 10),
    );
    expect(day.calls).toBe(10);
    await owner.get('/api/monitoring/overview?days=0').expect(400);
    await owner.get('/api/monitoring/overview?days=400').expect(400);
  });

  it('keeps data per workspace', async () => {
    const other = client();
    await other
      .post('/api/auth/register')
      .send({
        name: 'Other',
        email: `mon-o-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Other',
      })
      .expect(201);
    const o = (await other.get('/api/monitoring/overview?days=7').expect(200))
      .body;
    expect(o.totals.calls).toBe(0);
    expect(
      await other
        .get('/api/monitoring/alerts')
        .expect(200)
        .then((r) => r.body),
    ).toEqual([]);
  });

  it('budget: admin sets it, forecast and alerts follow the spend', async () => {
    expect(
      (await owner.get('/api/cost/budget').expect(200)).body.budgetUsd,
    ).toBeNull();
    await viewer
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 100 })
      .expect(403);
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: -5 })
      .expect(400);
    await addCalls(1, 'ok', new Date(), 10);
    const spent = (await owner.get('/api/cost/budget').expect(200)).body
      .spentUsd;
    expect(spent).toBeGreaterThanOrEqual(10);

    const b = (
      await owner
        .put('/api/cost/budget')
        .send({ monthlyBudgetUsd: spent / 0.85 })
        .expect(200)
    ).body;
    expect(b.usedPercent).toBeGreaterThan(80);
    expect(b.forecastUsd).toBeGreaterThanOrEqual(b.spentUsd);
    let alerts = (await owner.get('/api/monitoring/alerts').expect(200)).body;
    expect(alerts.map((a: { id: string }) => a.id)).toContain('budget-80');

    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: spent / 2 })
      .expect(200);
    alerts = (await owner.get('/api/monitoring/alerts').expect(200)).body;
    expect(alerts[0]).toMatchObject({
      id: 'budget-over',
      severity: 'critical',
    });

    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: null })
      .expect(200);
    alerts = (await owner.get('/api/monitoring/alerts').expect(200)).body;
    expect(
      alerts.find((a: { kind: string }) => a.kind === 'budget'),
    ).toBeUndefined();
  });

  it('alerts on an error spike and on poor ratings', async () => {
    await addCalls(
      6,
      'error',
      new Date(Date.now() - 3600_000),
      0,
      'Provider down',
    );
    let alerts = (await owner.get('/api/monitoring/alerts').expect(200)).body;
    expect(
      alerts.find((a: { id: string }) => a.id === `errors-${agentId}`),
    ).toMatchObject({
      kind: 'errors',
      title: expect.stringContaining('Support bot'),
    });

    for (let i = 0; i < 3; i++) {
      const r = (
        await owner
          .post(`/api/agents/${agentId}/run`)
          .send({ message: `q${i}` })
          .expect(201)
      ).body;
      await owner
        .post(`/api/conversations/messages/${r.messageId}/rating`)
        .send({ rating: -1 })
        .expect(201);
    }
    alerts = (await owner.get('/api/monitoring/alerts').expect(200)).body;
    expect(
      alerts.find((a: { id: string }) => a.id === `quality-${agentId}`),
    ).toMatchObject({ kind: 'quality', severity: 'critical' });
    const log = (
      await owner.get('/api/audit-logs?take=100').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(log).toContain('cost.budget_set');
  });
});
