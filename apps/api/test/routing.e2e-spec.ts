import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { RoutingService } from './../src/routing/routing.service.js';

const stamp = Date.now();

describe('Phase 5: smart model routing (e2e)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let routing: RoutingService;
  const client = () => request.agent(app.getHttpServer());
  let owner: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let orgId: string;
  const ids: Record<string, string> = {};

  const addModel = async (
    providerId: string,
    name: string,
    inP: number,
    outP: number,
    tier: string | null,
  ) => {
    const m = (
      await owner
        .post('/api/models')
        .send({
          providerId,
          modelId: name,
          displayName: name,
          inputPricePerM: inP,
          outputPricePerM: outP,
        })
        .expect(201)
    ).body;
    if (tier)
      await owner.patch(`/api/models/${m.id}`).send({ tier }).expect(200);
    ids[name] = m.id;
  };
  const calls = (
    name: string,
    n: number,
    status: 'ok' | 'error',
    latencyMs: number,
  ) =>
    db.modelCall.createMany({
      data: Array.from({ length: n }, () => ({
        organizationId: orgId,
        aiModelId: ids[name],
        source: 'test',
        status,
        latencyMs,
        costUsd: 0.001,
      })),
    });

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
    routing = app.get(RoutingService);
    owner = client();
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: `rt-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Routing',
      })
      .expect(201);
    orgId = (
      await db.membership.findFirstOrThrow({
        where: { user: { email: `rt-${stamp}@test.local` } },
      })
    ).organizationId;
    const provider = (
      await owner
        .post('/api/providers')
        .send({
          name: 'Cloud',
          type: 'openai_compatible',
          baseUrl: 'http://127.0.0.1:9/v1',
          apiKey: 'test-key',
        })
        .expect(201)
    ).body;
    await addModel(provider.id, 'Budget-B', 0.1, 0.4, 'balanced');
    await addModel(provider.id, 'Premium-B', 5, 15, 'balanced');
    await addModel(provider.id, 'Small-F', 0.05, 0.2, 'fast');
    await addModel(provider.id, 'Untiered', 1, 1, null);
    await owner
      .post('/api/organization/members')
      .send({
        email: `rtv-${stamp}@test.local`,
        name: 'Viewer',
        password: 'member-pass-1',
        role: 'VIEWER',
      })
      .expect(201);
    viewer = client();
    await viewer
      .post('/api/auth/login')
      .send({ email: `rtv-${stamp}@test.local`, password: 'member-pass-1' })
      .expect(200);
  }, 60_000);
  afterAll(() => app.close());

  it('shows the routing overview to everyone and lets only admins change the mode', async () => {
    const o = (await viewer.get('/api/routing').expect(200)).body;
    expect(o.mode).toBe('balanced');
    expect(o.modes.map((m: { id: string }) => m.id)).toEqual([
      'fixed',
      'balanced',
      'cheapest',
      'fastest',
      'quality',
    ]);
    expect(o.untiered).toEqual(['Untiered']);
    expect(
      o.tiers.find((t: { tier: string }) => t.tier === 'balanced').ranking,
    ).toHaveLength(2);
    await viewer
      .put('/api/routing/mode')
      .send({ mode: 'cheapest' })
      .expect(403);
    await owner.put('/api/routing/mode').send({ mode: 'bogus' }).expect(400);
    expect(
      (await owner.put('/api/routing/mode').send({ mode: 'fixed' }).expect(200))
        .body.mode,
    ).toBe('fixed');
    const log = (
      await owner.get('/api/audit-logs?take=50').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(log).toContain('routing.mode_set');
  });

  it('fixed mode keeps the old behaviour: the first model of the tier', async () => {
    await owner.put('/api/routing/mode').send({ mode: 'fixed' }).expect(200);
    expect((await routing.pick(orgId, 'balanced'))?.name).toBe('Budget-B');
  });

  it('chooses by cost, quality and speed from what really happened', async () => {
    await calls('Budget-B', 8, 'ok', 4000);
    await calls('Premium-B', 8, 'ok', 800);
    // Evaluation scores: Premium answers better.
    const agent = await db.agent.create({
      data: {
        organizationId: orgId,
        name: 'Evaluated',
        role: 'r',
        status: 'ACTIVE',
        createdById: 'x',
      },
    });
    const set = await db.testSet.create({
      data: {
        organizationId: orgId,
        agentId: agent.id,
        name: 'S',
        createdById: 'x',
      },
    });
    for (const [name, score] of [
      ['Budget-B', 3],
      ['Premium-B', 5],
    ] as const) {
      const run = await db.evalRun.create({
        data: {
          organizationId: orgId,
          testSetId: set.id,
          versionNumber: 1,
          judgeModelId: ids[name],
          agentModelId: ids[name],
          status: 'done',
          startedById: 'x',
        },
      });
      await db.evalResult.createMany({
        data: [0, 1, 2].map((position) => ({
          runId: run.id,
          caseId: `c${position}`,
          position,
          prompt: `p${position}`,
          expectation: 'e',
          score,
        })),
      });
    }
    const pickName = async (
      mode: string,
      tier: 'fast' | 'balanced' | 'strong' = 'balanced',
    ) => {
      await owner.put('/api/routing/mode').send({ mode }).expect(200);
      return (await routing.pick(orgId, tier))?.name;
    };
    expect(await pickName('cheapest')).toBe('Budget-B');
    expect(await pickName('quality')).toBe('Premium-B');
    expect(await pickName('fastest')).toBe('Premium-B');
    const o = (await owner.get('/api/routing').expect(200)).body;
    const ranking = o.tiers.find(
      (t: { tier: string }) => t.tier === 'balanced',
    ).ranking;
    expect(ranking.map((r: { name: string }) => r.name)).toEqual([
      'Premium-B',
      'Budget-B',
    ]);
    expect(ranking[0]).toMatchObject({
      qualitySource: 'evaluations',
      calls: 8,
      why: expect.stringContaining('judge score 5.0/5'),
    });
  });

  it('leaves out a model that keeps failing, and falls back to neighbouring tiers', async () => {
    await calls('Premium-B', 12, 'error', 500);
    await owner.put('/api/routing/mode').send({ mode: 'quality' }).expect(200);
    const pick = await routing.pick(orgId, 'balanced');
    expect(pick?.name).toBe('Budget-B');
    const ranking = (
      await owner.get('/api/routing').expect(200)
    ).body.tiers.find((t: { tier: string }) => t.tier === 'balanced').ranking;
    expect(ranking[1]).toMatchObject({ name: 'Premium-B', excluded: true });
    expect(ranking[1].why).toMatch(/Left out/);
    // No model in the "strong" tier: the next tier in order is used.
    expect((await routing.pick(orgId, 'strong'))?.name).toBe('Budget-B');
    expect((await routing.pick(orgId, 'fast'))?.name).toBe('Small-F');
  });

  it('keeps routing data inside the workspace and ignores disabled models', async () => {
    const other = client();
    await other
      .post('/api/auth/register')
      .send({
        name: 'Other',
        email: `rt-o-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Other',
      })
      .expect(201);
    const o = (await other.get('/api/routing').expect(200)).body;
    expect(
      o.tiers.every((t: { ranking: unknown[] }) => t.ranking.length === 0),
    ).toBe(true);
    await owner
      .patch(`/api/models/${ids['Small-F']}`)
      .send({ enabled: false })
      .expect(200);
    await owner.put('/api/routing/mode').send({ mode: 'balanced' }).expect(200);
    expect((await routing.pick(orgId, 'fast'))?.name).not.toBe('Small-F');
  });
});
