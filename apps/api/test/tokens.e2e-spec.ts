import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';
import { isExtensionRoute } from './../src/auth/tokens.js';

const stamp = Date.now();

describe('Personal access tokens for the browser extension (e2e)', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let db: PrismaService;
  let agentId: string;
  const client = () => request.agent(app.getHttpServer());
  /** A request with only the token: no cookie, like the extension. */
  const withToken = (token: string) => ({
    get: (url: string) =>
      request(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${token}`),
    post: (url: string) =>
      request(app.getHttpServer())
        .post(url)
        .set('Authorization', `Bearer ${token}`),
    delete: (url: string) =>
      request(app.getHttpServer())
        .delete(url)
        .set('Authorization', `Bearer ${token}`),
    patch: (url: string) =>
      request(app.getHttpServer())
        .patch(url)
        .set('Authorization', `Bearer ${token}`),
  });
  const mint = async (
    who: ReturnType<typeof request.agent>,
    name = 'Chrome',
    body: Record<string, unknown> = {},
  ) =>
    (
      await who
        .post('/api/tokens')
        .send({ name, ...body })
        .expect(201)
    ).body as { id: string; token: string; prefix: string };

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
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: `tok-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Tok',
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
    agentId = (
      await owner
        .post('/api/agents')
        .send({
          name: 'Helper',
          role: 'test',
          instructions: 'x',
          aiModelId: modelId,
        })
        .expect(201)
    ).body.id;
  });
  afterAll(() => app.close());

  it('creates a token that is shown once and never stored in the clear', async () => {
    const t = await mint(owner, 'Chrome at work', { expiresInDays: 30 });
    expect(t.token).toMatch(/^aios_[A-Za-z0-9_-]{40,}$/);
    expect(t.prefix).toBe(t.token.slice(0, 9));

    const list = (await owner.get('/api/tokens').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: t.id,
      name: 'Chrome at work',
      prefix: t.prefix,
    });
    expect(JSON.stringify(list)).not.toContain(t.token);
    expect(JSON.stringify(list)).not.toMatch(/tokenHash/);
    const stored = await db.apiToken.findUniqueOrThrow({ where: { id: t.id } });
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.tokenHash).not.toContain(t.token);
    expect(stored.expiresAt!.getTime()).toBeGreaterThan(
      Date.now() + 29 * 86_400_000,
    );
    await owner.delete(`/api/tokens/${t.id}`).expect(200);
  });

  it('works without a browser session, but only for what the extension needs', async () => {
    const { token } = await mint(owner);
    const ext = withToken(token);

    // Allowed: who am I, agents, running an agent, tasks, approvals, control status.
    expect((await ext.get('/api/auth/me').expect(200)).body).toMatchObject({
      role: 'OWNER',
      user: { name: 'Owner' },
    });
    expect(
      (await ext.get('/api/agents').expect(200)).body.some(
        (a: { id: string }) => a.id === agentId,
      ),
    ).toBe(true);
    const run = await ext
      .post(`/api/agents/${agentId}/run`)
      .send({ message: 'hello from the extension' })
      .expect(201);
    expect(run.body.text).toContain('hello from the extension');
    await ext.get(`/api/conversations/${run.body.conversationId}`).expect(200);
    await ext.get('/api/approvals').expect(200);
    await ext.get('/api/control/status').expect(200);
    await ext.get('/api/tasks').expect(200);

    // Refused: everything that manages the workspace, even though the owner could do it in the browser.
    for (const [method, url] of [
      ['get', '/api/organization/members'],
      ['get', '/api/audit-logs'],
      ['get', '/api/providers'],
      ['get', '/api/data-sources'],
      ['get', '/api/tokens'],
      ['post', '/api/tokens'],
      ['post', '/api/control/stop-all'],
      ['post', '/api/auth/change-password'],
      ['delete', `/api/conversations/${run.body.conversationId}`],
      ['post', '/api/agents'],
      ['post', '/api/providers'],
    ] as const) {
      const res = await ext[method](url).send({});
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.message).toMatch(/This token cannot do that/);
    }
  });

  it('is refused when revoked, expired, unknown or malformed', async () => {
    const t = await mint(owner, 'to revoke');
    await withToken(t.token).get('/api/auth/me').expect(200);
    await owner.delete(`/api/tokens/${t.id}`).expect(200);
    await withToken(t.token).get('/api/auth/me').expect(401);
    await owner.delete(`/api/tokens/${t.id}`).expect(404); // already gone

    const old = await mint(owner, 'expired');
    await db.apiToken.update({
      where: { id: old.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await withToken(old.token).get('/api/auth/me').expect(401);

    await withToken('aios_' + 'a'.repeat(43))
      .get('/api/auth/me')
      .expect(401);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not-a-token')
      .expect(401);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set('Authorization', 'Basic YTpi')
      .expect(401);
    await request(app.getHttpServer()).get('/api/auth/me').expect(401);
  });

  it('a token belongs to one person: others cannot see or revoke it, and the limit is ten', async () => {
    const mine = await mint(owner, 'mine');
    const colleague = client();
    await owner
      .post('/api/organization/members')
      .send({
        email: `col-${stamp}@test.local`,
        name: 'Colleague',
        password: 'colleague-pass-1',
        role: 'OPERATOR',
      })
      .expect(201);
    await colleague
      .post('/api/auth/login')
      .send({ email: `col-${stamp}@test.local`, password: 'colleague-pass-1' })
      .expect(200);
    expect((await colleague.get('/api/tokens').expect(200)).body).toEqual([]);
    await colleague.delete(`/api/tokens/${mine.id}`).expect(404);

    for (let i = 0; i < 10; i++) await mint(colleague, `t${i}`);
    expect(
      (
        await colleague
          .post('/api/tokens')
          .send({ name: 'eleventh' })
          .expect(400)
      ).body.message,
    ).toMatch(/already have 10 tokens/);
    await colleague.post('/api/tokens').send({ name: 'x' }).expect(400); // name too short
    await colleague
      .post('/api/tokens')
      .send({ name: 'ok name', expiresInDays: 9999 })
      .expect(400);
  });

  it('a token stops working when its owner is removed, changes their password, or has it reset', async () => {
    const admin = client();
    // removed
    const gone = `gone-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({
        email: gone,
        name: 'Leaver',
        password: 'leaver-pass-1',
        role: 'OPERATOR',
      })
      .expect(201);
    const leaver = client();
    await leaver
      .post('/api/auth/login')
      .send({ email: gone, password: 'leaver-pass-1' })
      .expect(200);
    const lt = await mint(leaver);
    await withToken(lt.token).get('/api/auth/me').expect(200);
    const members = (await owner.get('/api/organization/members').expect(200))
      .body as { id: string; user: { email: string } }[];
    await owner
      .delete(
        `/api/organization/members/${members.find((m) => m.user.email === gone)!.id}`,
      )
      .expect(200);
    await withToken(lt.token).get('/api/auth/me').expect(401);

    // password changed by the person
    const changer = `chg-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({
        email: changer,
        name: 'Changer',
        password: 'changer-pass-1',
        role: 'OPERATOR',
      })
      .expect(201);
    const c = client();
    await c
      .post('/api/auth/login')
      .send({ email: changer, password: 'changer-pass-1' })
      .expect(200);
    const ct = await mint(c);
    await withToken(ct.token).get('/api/auth/me').expect(200);
    await c
      .post('/api/auth/change-password')
      .send({
        currentPassword: 'changer-pass-1',
        newPassword: 'changer-pass-2',
      })
      .expect(200);
    await withToken(ct.token).get('/api/auth/me').expect(401);

    // password reset by an administrator
    const reset = `rst-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({
        email: reset,
        name: 'Reset',
        password: 'reset-pass-1',
        role: 'OPERATOR',
      })
      .expect(201);
    const r = client();
    await r
      .post('/api/auth/login')
      .send({ email: reset, password: 'reset-pass-1' })
      .expect(200);
    const rt = await mint(r);
    await withToken(rt.token).get('/api/auth/me').expect(200);
    const rm = (
      (await owner.get('/api/organization/members').expect(200)).body as {
        id: string;
        user: { email: string };
      }[]
    ).find((m) => m.user.email === reset)!;
    await owner
      .post(`/api/organization/members/${rm.id}/reset-password`)
      .send({ password: 'reset-pass-2' })
      .expect(201);
    await withToken(rt.token).get('/api/auth/me').expect(401);
    void admin;
  }, 30_000);

  it('an operator can approve or reject agent actions with a token, and it is recorded under their name', async () => {
    delete process.env.SMTP_URL; // nothing may really be sent from a test
    const me = (await owner.get('/api/auth/me').expect(200)).body.user
      .id as string;
    const modelId = (await owner.get('/api/models').expect(200)).body[0]
      .id as string;
    const mailer = (
      await owner
        .post('/api/agents')
        .send({
          name: 'Mailer',
          role: 'test',
          instructions: 'x',
          aiModelId: modelId,
          tools: ['send_email'],
        })
        .expect(201)
    ).body.id as string;
    const { token } = await mint(owner, 'approver');
    const ext = withToken(token);
    const ask = async (subject: string) => {
      const r = await ext
        .post(`/api/agents/${mailer}/run`)
        .send({
          message: `mock:call send_email {"to":"a@example.com","subject":"${subject}","body":"Hello"}`,
        })
        .expect(201);
      expect(r.body.text).toContain('waiting_for_approval');
    };
    const pending = async (subject: string) =>
      (
        (await ext.get('/api/approvals?status=PENDING').expect(200)).body as {
          id: string;
          summary: string;
        }[]
      ).find((a) => a.summary.includes(subject))!;

    await ask('First');
    await ask('Second');
    const a = await pending('First');
    const b = await pending('Second');
    expect(a.summary).toBe('Send email to a@example.com: "First"');

    // Approved: carried out (no mail server here, so it reports that honestly instead of pretending).
    const done = (
      await ext.post(`/api/approvals/${a.id}/approve`).send({}).expect(201)
    ).body;
    expect(done).toMatchObject({
      status: 'FAILED',
      error: expect.stringMatching(/No email server/),
    });
    // Rejected: nothing happens.
    const rejected = (
      await ext
        .post(`/api/approvals/${b.id}/reject`)
        .send({ note: 'Not now' })
        .expect(201)
    ).body;
    expect(rejected).toMatchObject({ status: 'REJECTED', note: 'Not now' });
    await ext.post(`/api/approvals/${a.id}/approve`).send({}).expect(409); // decided once only

    const log = (await owner.get('/api/audit-logs?take=200').expect(200))
      .body as { action: string; actorId: string; actorType: string }[];
    for (const action of ['approval.approved', 'approval.rejected'])
      expect(log.find((e) => e.action === action)).toMatchObject({
        actorType: 'USER',
        actorId: me,
      });
  });

  it('a viewer with a token still cannot do what viewers cannot do', async () => {
    const email = `view-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({
        email,
        name: 'Viewer',
        password: 'viewer-pass-1',
        role: 'VIEWER',
      })
      .expect(201);
    const v = client();
    await v
      .post('/api/auth/login')
      .send({ email, password: 'viewer-pass-1' })
      .expect(200);
    const { token } = await mint(v);
    await withToken(token).get('/api/agents').expect(200);
    await withToken(token)
      .post(`/api/agents/${agentId}/run`)
      .send({ message: 'hi there' })
      .expect(403); // running agents needs Operator
    await withToken(token)
      .post('/api/approvals/whatever/approve')
      .send({})
      .expect(403);
  });
});

describe('extension route allow-list', () => {
  it.each([
    ['GET', '/api/agents', true],
    ['GET', '/api/agents/abc123', true],
    ['POST', '/api/agents/abc123/run', true],
    ['POST', '/api/agents', false],
    ['PATCH', '/api/agents/abc123', false],
    ['POST', '/api/agents/abc123/versions', false],
    ['POST', '/api/agents/abc123/status', false],
    ['GET', '/api/agents/abc/run', false],
    ['POST', '/api/approvals/abc/approve', true],
    ['POST', '/api/approvals/abc/approve/extra', false],
    ['GET', '/api/organization/members', false],
    ['GET', '/api/auth/me/', true],
    ['GET', '/api/auth/me/../tokens', false],
    ['POST', '/api/tasks', true],
    ['DELETE', '/api/tasks/abc', false],
  ])('%s %s -> %s', (method, path, allowed) => {
    expect(isExtensionRoute(method, path)).toBe(allowed);
  });
});
