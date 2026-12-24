import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';
import { PublicApiController } from './../src/public-api/public-api.controller.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { verifyWebhook } from './../src/public-api/webhook.js';

const stamp = Date.now();
const HOOK = 'https://93.184.216.34/aios-hook'; // a public address; fetch is faked, nothing is sent

describe('Phase 6: public API, API keys and webhooks (e2e)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let api: PublicApiController;
  const http = () => request(app.getHttpServer());
  const client = () => request.agent(app.getHttpServer());
  let owner: ReturnType<typeof request.agent>;
  let operator: ReturnType<typeof request.agent>;
  let agentA: string;
  let agentB: string;
  let key: { id: string; token: string; webhookSecret: string };
  let keyA: { id: string; token: string };
  const auth = (k: { token: string }) => ({
    Authorization: `Bearer ${k.token}`,
  });
  const fetchMock = vi.fn();
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    process.env.WEBHOOK_RETRY_MS = '0,0';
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
    api = app.get(PublicApiController);
    owner = client();
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: `pa-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Public API',
      })
      .expect(201);
    const provider = await owner
      .post('/api/providers')
      .send({ name: 'Mock', type: 'mock' })
      .expect(201);
    await owner
      .post(`/api/providers/${provider.body.id}/sync-models`)
      .expect(201);
    const modelId = (await owner.get('/api/models').expect(200)).body[0].id;
    const make = async (name: string) =>
      (
        await owner
          .post('/api/agents')
          .send({
            name,
            role: 'tester',
            instructions: 'Answer.',
            aiModelId: modelId,
          })
          .expect(201)
      ).body.id as string;
    agentA = await make('Agent A');
    agentB = await make('Agent B');
    for (const id of [agentA, agentB])
      await owner
        .post(`/api/agents/${id}/status`)
        .send({ status: 'ACTIVE' })
        .expect(201);
    await owner
      .post('/api/organization/members')
      .send({
        email: `pao-${stamp}@test.local`,
        name: 'Operator',
        password: 'member-pass-1',
        role: 'OPERATOR',
      })
      .expect(201);
    operator = client();
    await operator
      .post('/api/auth/login')
      .send({ email: `pao-${stamp}@test.local`, password: 'member-pass-1' })
      .expect(200);
    key = (
      await owner
        .post('/api/tokens')
        .send({ name: 'CRM', scope: 'service' })
        .expect(201)
    ).body;
    keyA = (
      await owner
        .post('/api/tokens')
        .send({ name: 'Only A', scope: 'service', agentIds: [agentA] })
        .expect(201)
    ).body;
  }, 90_000);
  afterAll(async () => {
    globalThis.fetch = realFetch;
    await app.close();
  });
  beforeEach(() => {
    fetchMock.mockReset();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
  });

  it('only administrators create API keys, shown once with a webhook secret', async () => {
    expect(key.token).toMatch(/^aios_sk_/);
    expect(key.webhookSecret).toMatch(/^whsec_/);
    await operator
      .post('/api/tokens')
      .send({ name: 'Nope', scope: 'service' })
      .expect(403);
    await owner
      .post('/api/tokens')
      .send({ name: 'Bad', scope: 'service', agentIds: ['nope'] })
      .expect(400);
    await owner
      .post('/api/tokens')
      .send({ name: 'Bad', scope: 'extension', agentIds: [agentA] })
      .expect(400);
    const list = (await owner.get('/api/tokens').expect(200)).body;
    expect(list.map((t: { name: string }) => t.name)).toEqual(
      expect.arrayContaining(['CRM', 'Only A']),
    );
    expect(
      list.find((t: { name: string }) => t.name === 'Only A'),
    ).toMatchObject({ scope: 'service', agentIds: [agentA] });
    expect(JSON.stringify(list)).not.toContain(key.token);
    expect(JSON.stringify(list)).not.toContain('whsec_');
    // Operators do not see the workspace's API keys.
    expect((await operator.get('/api/tokens').expect(200)).body).toEqual([]);
  });

  it('a key reaches /v1 only, and extension tokens cannot reach /v1', async () => {
    await http().get('/api/v1/agents').expect(401);
    await http()
      .get('/api/v1/agents')
      .set('Authorization', 'Bearer aios_sk_notarealkeynotarealkeynotarealkey')
      .expect(401);
    for (const path of [
      '/api/agents',
      '/api/auth/me',
      '/api/tokens',
      '/api/organization/members',
      '/api/audit-logs',
    ])
      await http().get(path).set(auth(key)).expect(403);
    await http()
      .post('/api/tokens')
      .set(auth(key))
      .send({ name: 'x', scope: 'service' })
      .expect(403);
    const ext = (
      await owner.post('/api/tokens').send({ name: 'Extension' }).expect(201)
    ).body;
    await http().get('/api/v1/agents').set(auth(ext)).expect(403);
    await http().get('/api/agents').set(auth(ext)).expect(200);
  });

  it('lists agents and runs one synchronously; a key limited to one agent cannot see the other', async () => {
    const all = (await http().get('/api/v1/agents').set(auth(key)).expect(200))
      .body.agents;
    expect(all.map((a: { name: string }) => a.name)).toEqual([
      'Agent A',
      'Agent B',
    ]);
    const only = (
      await http().get('/api/v1/agents').set(auth(keyA)).expect(200)
    ).body.agents;
    expect(only.map((a: { id: string }) => a.id)).toEqual([agentA]);

    const run = (
      await http()
        .post(`/api/v1/agents/${agentA}/run`)
        .set(auth(key))
        .send({ message: 'hello api', metadata: { crmId: 42 } })
        .expect(201)
    ).body;
    expect(run).toMatchObject({
      status: 'completed',
      agentId: agentA,
      metadata: { crmId: 42 },
      callback: null,
    });
    expect(run.output).toContain('hello api');
    expect(run.model).toEqual(expect.any(String));
    await http()
      .post(`/api/v1/agents/${agentB}/run`)
      .set(auth(keyA))
      .send({ message: 'sneaky' })
      .expect(404);
    await http()
      .post('/api/v1/agents/nope/run')
      .set(auth(key))
      .send({ message: 'x' })
      .expect(404);
    await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(key))
      .send({ message: '' })
      .expect(400);
    await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(key))
      .send({ message: 'x', metadata: { big: 'y'.repeat(3000) } })
      .expect(400);
    await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(key))
      .send({ message: 'x', unknown: true })
      .expect(400);
    // The run shows only up to the key that made it.
    expect(
      (await http().get(`/api/v1/runs/${run.id}`).set(auth(key)).expect(200))
        .body.output,
    ).toContain('hello api');
    await http().get(`/api/v1/runs/${run.id}`).set(auth(keyA)).expect(404);
    expect(
      (await http().get('/api/v1/runs?limit=5').set(auth(key)).expect(200)).body
        .runs.length,
    ).toBeGreaterThan(0);
    // Not saved as a chat.
    expect(
      await db.conversation.count({
        where: { organization: { name: 'Public API' } },
      }),
    ).toBe(0);
  });

  it('async runs return at once and are fetched later', async () => {
    const started = await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(key))
      .send({ message: 'later please', async: true })
      .expect(202);
    expect(started.body.status).toMatch(/queued|running/);
    await api.idle();
    const done = (
      await http()
        .get(`/api/v1/runs/${started.body.id}`)
        .set(auth(key))
        .expect(200)
    ).body;
    expect(done).toMatchObject({ status: 'completed' });
    expect(done.finishedAt).toBeTruthy();
  });

  it('the same Idempotency-Key returns the same run instead of running twice', async () => {
    const send = () =>
      http()
        .post(`/api/v1/agents/${agentA}/run`)
        .set(auth(key))
        .set('Idempotency-Key', 'order-1001')
        .send({ message: 'once only' });
    const first = (await send().expect(201)).body;
    const second = (await send().expect(200)).body;
    expect(second.id).toBe(first.id);
    expect(
      await db.apiRun.count({ where: { idempotencyKey: 'order-1001' } }),
    ).toBe(1);
    await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(keyA))
      .set('Idempotency-Key', 'order-1001')
      .send({ message: 'other key' })
      .expect(201); // keys do not share keys
    await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(key))
      .set('Idempotency-Key', 'x'.repeat(101))
      .send({ message: 'x' })
      .expect(400);
  });

  it('delivers a signed webhook when the run finishes, retrying a failing receiver', async () => {
    fetchMock
      .mockResolvedValueOnce({ status: 500 })
      .mockResolvedValueOnce({ status: 502 })
      .mockResolvedValueOnce({ status: 200 });
    const started = (
      await http()
        .post(`/api/v1/agents/${agentA}/run`)
        .set(auth(key))
        .send({
          message: 'call me back',
          callbackUrl: HOOK,
          metadata: { ref: 'abc' },
        })
        .expect(202)
    ).body;
    expect(started.callback).toMatchObject({ url: HOOK, status: 'pending' });
    await api.idle();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const [url, init] = fetchMock.mock.calls[2] as [
      URL,
      RequestInit & { headers: Record<string, string> },
    ];
    expect(String(url)).toBe(HOOK);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    const body = init.body as string;
    expect(init.headers['X-AIOS-Event']).toBe('run.completed');
    expect(
      verifyWebhook(
        key.webhookSecret,
        init.headers['X-AIOS-Timestamp'],
        body,
        init.headers['X-AIOS-Signature'],
      ),
    ).toBe(true);
    expect(
      verifyWebhook(
        keyA.token,
        init.headers['X-AIOS-Timestamp'],
        body,
        init.headers['X-AIOS-Signature'],
      ),
    ).toBe(false);
    const parsed = JSON.parse(body);
    expect(parsed).toMatchObject({
      event: 'run.completed',
      data: { id: started.id, status: 'completed', metadata: { ref: 'abc' } },
    });
    expect(parsed.data.output).toContain('call me back');
    expect(
      (
        await http()
          .get(`/api/v1/runs/${started.id}`)
          .set(auth(key))
          .expect(200)
      ).body.callback,
    ).toMatchObject({ status: 'delivered', attempts: 3 });
  });

  it('gives up on a receiver that never answers and says so', async () => {
    fetchMock.mockRejectedValue(new Error('connect ECONNREFUSED'));
    const started = (
      await http()
        .post(`/api/v1/agents/${agentA}/run`)
        .set(auth(key))
        .send({ message: 'nobody home', callbackUrl: HOOK })
        .expect(202)
    ).body;
    await api.idle();
    const run = (
      await http().get(`/api/v1/runs/${started.id}`).set(auth(key)).expect(200)
    ).body;
    expect(run.status).toBe('completed'); // the work succeeded; only the delivery failed
    expect(run.callback).toMatchObject({
      status: 'failed',
      attempts: 3,
      error: expect.stringContaining('ECONNREFUSED'),
    });
  });

  it('refuses unsafe callback addresses', async () => {
    const bad = async (callbackUrl: string, expected: RegExp) =>
      expect(
        (
          await http()
            .post(`/api/v1/agents/${agentA}/run`)
            .set(auth(key))
            .send({ message: 'x', callbackUrl })
            .expect(400)
        ).body.message,
      ).toEqual(expect.stringMatching(expected));
    await bad('http://93.184.216.34/hook', /https/);
    await bad('https://127.0.0.1/hook', /not allowed/);
    await bad('https://169.254.169.254/latest/meta-data', /not allowed/);
    await bad('https://localhost/hook', /not allowed/);
    await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(key))
      .send({ message: 'x', callbackUrl: 'ftp://example.com/x' })
      .expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a stopped agent, the kill switch and revoked keys are respected', async () => {
    await owner
      .post(`/api/agents/${agentB}/status`)
      .send({ status: 'PAUSED' })
      .expect(201);
    await http()
      .post(`/api/v1/agents/${agentB}/run`)
      .set(auth(key))
      .send({ message: 'x' })
      .expect(409);
    expect(
      (
        await http().get('/api/v1/agents').set(auth(key)).expect(200)
      ).body.agents.map((a: { id: string }) => a.id),
    ).toEqual([agentA]);

    const org = await db.organization.findFirstOrThrow({
      where: { name: 'Public API' },
    });
    await db.organization.update({
      where: { id: org.id },
      data: { haltedAt: new Date() },
    });
    const halted = (
      await http()
        .post(`/api/v1/agents/${agentA}/run`)
        .set(auth(key))
        .send({ message: 'x' })
        .expect(201)
    ).body;
    await db.organization.update({
      where: { id: org.id },
      data: { haltedAt: null },
    });
    expect(halted).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('kill switch'),
    });

    await owner.delete(`/api/tokens/${keyA.id}`).expect(200);
    await http().get('/api/v1/agents').set(auth(keyA)).expect(401);
    const log = (
      await owner.get('/api/audit-logs?take=100').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(log).toEqual(
      expect.arrayContaining(['auth.token_created', 'auth.token_revoked']),
    );
  });

  it('keeps workspaces apart', async () => {
    const other = client();
    await other
      .post('/api/auth/register')
      .send({
        name: 'Other',
        email: `pa-o-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Other',
      })
      .expect(201);
    const theirs = (
      await other
        .post('/api/tokens')
        .send({ name: 'Theirs', scope: 'service' })
        .expect(201)
    ).body;
    expect(
      (await http().get('/api/v1/agents').set(auth(theirs)).expect(200)).body
        .agents,
    ).toEqual([]);
    await http()
      .post(`/api/v1/agents/${agentA}/run`)
      .set(auth(theirs))
      .send({ message: 'x' })
      .expect(404);
    expect(
      (await other.get('/api/tokens').expect(200)).body.map(
        (t: { name: string }) => t.name,
      ),
    ).toEqual(['Theirs']);
    await other.delete(`/api/tokens/${key.id}`).expect(404);
  });
});
