import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';

describe('Control Center: approvals, kill switch, limits (e2e)', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let mockModelId: string;

  const newAgent = async (tools: string[] = [], extra: Record<string, unknown> = {}) => {
    const a = await owner.post('/api/agents')
      .send({ name: `Agent ${Math.random().toString(36).slice(2, 7)}`, role: 'a test agent', instructions: 'Test.', aiModelId: mockModelId, tools, ...extra })
      .expect(201);
    return a.body.id as string;
  };
  const run = (agentId: string, message: string) => owner.post(`/api/agents/${agentId}/run`).send({ message });
  /** Starts a run without waiting for it, then waits until the Control Center lists it. */
  const startLive = async (agentId: string, seconds = 30) => {
    const pending = run(agentId, `mock:wait ${seconds}`).then((r) => r);
    for (let i = 0; i < 50; i++) {
      const s = await owner.get('/api/control/status').expect(200);
      const live = s.body.runs.find((r: { agentId: string }) => r.agentId === agentId);
      if (live) return { pending, live };
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('run never showed up');
  };

  beforeAll(async () => {
    delete process.env.SMTP_URL; // no real email may leave a test
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    owner = request.agent(app.getHttpServer());
    await owner.post('/api/auth/register')
      .send({ name: 'Owner', email: `ctl-${Date.now()}@test.local`, password: 'password123', organizationName: 'Ctl' }).expect(201);
    const provider = await owner.post('/api/providers').send({ name: 'Mock', type: 'mock' }).expect(201);
    await owner.post(`/api/providers/${provider.body.id}/sync-models`).expect(201);
    mockModelId = (await owner.get('/api/models').expect(200)).body[0].id;
  });
  afterAll(() => app.close());

  it('holds an email for approval; approving (edited) carries it out, rejecting does not', async () => {
    const agentId = await newAgent(['send_email']);
    const r = await run(agentId, 'mock:call send_email {"to":"client@example.com","subject":"Hello","body":"Draft text"}').expect(201);
    expect(r.body.text).toContain('waiting_for_approval');

    const pending = (await owner.get('/api/approvals?status=PENDING').expect(200)).body;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ tool: 'send_email', risk: 'high', summary: 'Send email to client@example.com: "Hello"' });
    expect((await owner.get('/api/control/status').expect(200)).body.pendingApprovals).toBe(1);

    // Invalid edits are refused; a valid edit is used. No SMTP server here, so it fails honestly instead of pretending.
    await owner.post(`/api/approvals/${pending[0].id}/approve`).send({ input: { to: 'not-an-email', subject: 'x', body: 'y' } }).expect(400);
    const done = await owner.post(`/api/approvals/${pending[0].id}/approve`)
      .send({ input: { to: 'client@example.com', subject: 'Hello (edited)', body: 'Final text' } }).expect(201);
    expect(done.body).toMatchObject({ status: 'FAILED', summary: 'Send email to client@example.com: "Hello (edited)"' });
    expect(done.body.error).toMatch(/No email server/);
    await owner.post(`/api/approvals/${pending[0].id}/approve`).send({}).expect(409); // decided once only

    await run(agentId, 'mock:call send_email {"to":"a@example.com","subject":"Second","body":"x"}').expect(201);
    const second = (await owner.get('/api/approvals?status=PENDING').expect(200)).body[0];
    const rejected = await owner.post(`/api/approvals/${second.id}/reject`).send({ note: 'Not now' }).expect(201);
    expect(rejected.body).toMatchObject({ status: 'REJECTED', note: 'Not now' });

    const audit = (await owner.get('/api/audit-logs').expect(200)).body.map((e: { action: string }) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['approval.requested', 'approval.approved', 'approval.rejected']));
  });

  it('http_request: GET runs at once (private addresses blocked), POST waits for approval', async () => {
    const agentId = await newAgent(['http_request']);
    const blocked = await run(agentId, 'mock:call http_request {"method":"GET","url":"http://127.0.0.1:4000/api/health"}').expect(201);
    expect(blocked.body.text).toMatch(/error/i);
    const post = await run(agentId, 'mock:call http_request {"method":"POST","url":"https://example.com/api","body":"{}"}').expect(201);
    expect(post.body.text).toContain('waiting_for_approval');
    const pending = (await owner.get('/api/approvals?status=PENDING').expect(200)).body;
    expect(pending.some((a: { summary: string }) => a.summary === 'POST https://example.com/api')).toBe(true);
  });

  it('only tools given to the agent can be called', async () => {
    const agentId = await newAgent([]);
    const r = await run(agentId, 'mock:call send_email {"to":"a@example.com","subject":"x","body":"y"}').expect(201);
    expect(r.body.text).toContain('not available');
  });

  it('lists live runs and stops one', async () => {
    const agentId = await newAgent();
    const { pending, live } = await startLive(agentId);
    expect(live).toMatchObject({ agentId, source: 'playground', label: 'mock:wait 30' });
    await owner.post(`/api/control/runs/${live.id}/stop`).expect(201);
    const res = await pending;
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/Stopped by a person/);
    expect((await owner.get('/api/control/status').expect(200)).body.runs).toHaveLength(0);
  });

  it('pausing an agent stops its running work', async () => {
    const agentId = await newAgent();
    await owner.post(`/api/agents/${agentId}/status`).send({ status: 'ACTIVE' }).expect(201);
    const { pending } = await startLive(agentId);
    await owner.post(`/api/agents/${agentId}/status`).send({ status: 'PAUSED' }).expect(201);
    expect((await pending).body.message).toMatch(/paused/);
  });

  it('kill switch: Stop all halts every run and blocks new ones until resumed', async () => {
    const a = await newAgent();
    const b = await newAgent();
    const runA = await startLive(a);
    const runB = await startLive(b);
    const stop = await owner.post('/api/control/stop-all').expect(201);
    expect(stop.body.runsStopped).toBe(2);
    for (const r of [await runA.pending, await runB.pending]) {
      expect(r.status).toBe(409);
      expect(r.body.message).toMatch(/kill switch/);
    }
    expect((await owner.get('/api/control/status').expect(200)).body.halted).toBe(true);
    expect((await run(a, 'hello').expect(409)).body.message).toMatch(/All agents are stopped/);

    await owner.post('/api/control/resume').expect(201);
    expect((await run(a, 'hello').expect(201)).body.text).toContain('hello');
  });

  it('enforces the agent time limit and validates limits', async () => {
    await owner.post('/api/agents')
      .send({ name: 'Bad limits', role: 'test', instructions: 'x', aiModelId: mockModelId, maxSteps: 50 }).expect(400);
    const agentId = await newAgent([], { maxRuntimeSec: 5 });
    const started = Date.now();
    const r = await run(agentId, 'mock:wait 30').expect(409);
    expect(r.body.message).toMatch(/time limit of 5s/);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 15_000);
});
