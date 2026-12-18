import 'dotenv/config';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Control Center, part 2: pause/resume, workflow approvals, data sources, policies (e2e)', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let mockModelId: string;
  const dir = mkdtempSync(join(tmpdir(), 'aios-e2e-'));

  const newAgent = async (extra: Record<string, unknown> = {}) =>
    (
      await owner
        .post('/api/agents')
        .send({
          name: `Agent ${Math.random().toString(36).slice(2, 7)}`,
          role: 'a test agent',
          instructions: 'Test.',
          aiModelId: mockModelId,
          ...extra,
        })
        .expect(201)
    ).body.id as string;

  const run = (agentId: string, message: string) =>
    owner.post(`/api/agents/${agentId}/run`).send({ message });

  const getRun = async (id: string) =>
    (await owner.get(`/api/workflow-runs/${id}`).expect(200)).body;
  const until = async (id: string, test: (r: any) => boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const r = await getRun(id);
      if (test(r)) return r;
      if (Date.now() > end)
        throw new Error(
          `Timed out; run is ${r.status}: ${JSON.stringify(r.steps.map((s: any) => s.status))}`,
        );
      await sleep(150);
    }
  };
  const startWorkflow = async (
    steps: { agentId: string; name: string; instruction: string }[],
  ) => {
    const wf = await owner
      .post('/api/workflows')
      .send({ name: `WF ${Math.random().toString(36).slice(2, 6)}`, steps })
      .expect(201);
    return (
      await owner
        .post(`/api/workflows/${wf.body.id}/run`)
        .send({ input: 'Please run this test workflow.' })
        .expect(201)
    ).body.id as string;
  };

  beforeAll(async () => {
    delete process.env.SMTP_URL;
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
    owner = request.agent(app.getHttpServer());
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: `ctl2-${Date.now()}@test.local`,
        password: 'password123',
        organizationName: 'Ctl2',
      })
      .expect(201);
    const provider = await owner
      .post('/api/providers')
      .send({ name: 'Mock', type: 'mock' })
      .expect(201);
    await owner
      .post(`/api/providers/${provider.body.id}/sync-models`)
      .expect(201);
    mockModelId = (await owner.get('/api/models').expect(200)).body[0].id;
  });
  afterAll(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('pauses a workflow mid-step, lets a person edit finished work, and resumes from there', async () => {
    const agent = await newAgent();
    const id = await startWorkflow([
      { agentId: agent, name: 'Draft', instruction: 'mock:wait 1' },
      { agentId: agent, name: 'Slow step', instruction: 'mock:wait 8' },
      { agentId: agent, name: 'Final', instruction: 'Summarise everything.' },
    ]);
    await until(id, (r) => r.steps[1].status === 'RUNNING');
    await owner.post(`/api/workflow-runs/${id}/pause`).expect(201);
    const paused = await until(id, (r) => r.status === 'PAUSED');
    expect(paused.steps.map((s: any) => s.status)).toEqual([
      'DONE',
      'PENDING',
      'PENDING',
    ]); // the slow step goes back to pending
    expect(paused.pausedReason).toMatch(/Paused by a person/);

    // Only a finished step can be edited, and only while paused.
    await owner
      .patch(`/api/workflow-runs/${id}/steps/${paused.steps[1].id}`)
      .send({ output: 'x' })
      .expect(409);
    await owner
      .patch(`/api/workflow-runs/${id}/steps/${paused.steps[0].id}`)
      .send({ output: 'EDITED BY A PERSON: budget is 5000' })
      .expect(200);

    await owner.post(`/api/workflow-runs/${id}/resume`).expect(201);
    const done = await until(id, (r) => r.status === 'DONE', 30_000);
    expect(done.steps.map((s: any) => s.status)).toEqual([
      'DONE',
      'DONE',
      'DONE',
    ]);
    expect(done.output).toContain('EDITED BY A PERSON: budget is 5000'); // the last step built on the edited text
    expect(done.steps[0].meta.editedByPerson).toBe(true);
    const audit = (await owner.get('/api/audit-logs').expect(200)).body.map(
      (e: any) => e.action,
    );
    expect(audit).toContain('workflow.step_edited');
    await owner.post(`/api/workflow-runs/${id}/resume`).expect(409);
  }, 60_000);

  it('a workflow step that asks for approval makes the whole workflow wait, then it continues', async () => {
    const mailer = await newAgent({ tools: ['send_email'] });
    const writer = await newAgent();
    const id = await startWorkflow([
      {
        agentId: mailer,
        name: 'Send the news',
        instruction:
          'mock:call send_email {"to":"client@example.com","subject":"News","body":"Hello"}',
      },
      { agentId: writer, name: 'Report', instruction: 'Report what happened.' },
    ]);
    const waiting = await until(id, (r) => r.status === 'WAITING');
    expect(waiting.steps.map((s: any) => s.status)).toEqual([
      'DONE',
      'PENDING',
    ]);
    expect(waiting.pausedReason).toMatch(
      /Waiting for approval.*Send email to client@example.com/,
    );
    await owner.post(`/api/workflow-runs/${id}/resume`).expect(409); // cannot skip the approval

    const pending = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body.find((a: any) => a.workflowRunId === id);
    expect(pending).toBeTruthy();
    await owner
      .post(`/api/approvals/${pending.id}/reject`)
      .send({ note: 'Not this week' })
      .expect(201);

    const done = await until(id, (r) => r.status === 'DONE');
    expect(done.steps[0].output).toMatch(
      /Approval: Send email to client@example.com: "News" → rejected by a person \(note: Not this week\)/,
    );
    expect(done.output).toContain('rejected by a person'); // the next step knew it did not happen
  }, 40_000);

  it('data sources: admin-managed, read-only, and only for agents that were given them', async () => {
    const dbFile = join(dir, 'shop.db');
    const require = createRequire(import.meta.url);
    const Database =
      require('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(dbFile);
    db.exec(
      'CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL); INSERT INTO orders (total) VALUES (10), (20), (30);',
    );
    db.close();
    const docs = join(dir, 'docs');
    mkdirSync(docs);
    writeFileSync(join(docs, 'faq.txt'), 'Refunds take 5 days.');

    // Validation and secrets
    await owner
      .post('/api/data-sources')
      .send({ name: 'bad', type: 'sqlite', path: join(dir, 'missing.db') })
      .expect(400);
    await owner
      .post('/api/data-sources')
      .send({ name: 'bad', type: 'folder', path: dbFile })
      .expect(400);
    await owner
      .post('/api/data-sources')
      .send({ name: 'bad', type: 'postgres', connectionUrl: 'mysql://x' })
      .expect(400);
    const shop = (
      await owner
        .post('/api/data-sources')
        .send({
          name: 'shop',
          description: 'Orders',
          type: 'sqlite',
          path: dbFile,
        })
        .expect(201)
    ).body;
    const kb = (
      await owner
        .post('/api/data-sources')
        .send({ name: 'docs', type: 'folder', path: docs })
        .expect(201)
    ).body;
    const pg = (
      await owner
        .post('/api/data-sources')
        .send({
          name: 'warehouse',
          type: 'postgres',
          connectionUrl: 'postgres://u:pw@localhost:1/db',
        })
        .expect(201)
    ).body;
    expect(pg.hasSecret).toBe(true);
    expect(
      JSON.stringify((await owner.get('/api/data-sources').expect(200)).body),
    ).not.toContain('pw@localhost'); // secret never returned
    await owner
      .post('/api/data-sources')
      .send({ name: 'shop', type: 'folder', path: docs })
      .expect(409);
    expect(
      (await owner.post(`/api/data-sources/${shop.id}/test`).expect(201)).body,
    ).toMatchObject({ ok: true, detail: expect.stringContaining('orders') });
    expect(
      (await owner.post(`/api/data-sources/${pg.id}/test`).expect(201)).body.ok,
    ).toBe(false); // nothing listens on port 1

    // An agent given only "shop": can query it, cannot read the folder
    const analyst = await newAgent({
      tools: ['database_query', 'read_file'],
      dataSourceIds: [shop.id],
    });
    const q = await run(
      analyst,
      'mock:call database_query {"source":"shop","sql":"SELECT SUM(total) AS revenue FROM orders"}',
    ).expect(201);
    expect(q.body.text).toContain('"revenue":60');
    expect(q.body.meta.steps[0]).toMatchObject({
      tool: 'database_query',
      ok: true,
      detail: '1 row(s)',
    });
    expect(
      (
        await run(
          analyst,
          'mock:call database_query {"source":"shop","sql":"DELETE FROM orders"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/Only SELECT/);
    expect(
      (
        await run(
          analyst,
          'mock:call read_file {"source":"docs","path":"faq.txt"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/not available/); // no folder given

    // An agent given both: reads the folder; traversal is blocked
    const helper = await newAgent({
      tools: ['read_file'],
      dataSourceIds: [kb.id],
    });
    expect(
      (
        await run(
          helper,
          'mock:call read_file {"source":"docs","path":"faq.txt"}',
        ).expect(201)
      ).body.text,
    ).toContain('Refunds take 5 days.');
    expect(
      (
        await run(
          helper,
          'mock:call read_file {"source":"docs","path":"../shop.db"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/outside/);

    // approveAll: even reads wait for a person; approving carries the read out
    const careful = await newAgent({
      tools: ['database_query'],
      dataSourceIds: [shop.id],
      approveAllActions: true,
    });
    const wait = await run(
      careful,
      'mock:call database_query {"source":"shop","sql":"SELECT COUNT(*) AS n FROM orders"}',
    ).expect(201);
    expect(wait.body.text).toContain('waiting_for_approval');
    const ap = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body.find((a: any) => a.summary.startsWith('Query shop'));
    expect(ap.risk).toBe('high');
    const approved = (
      await owner.post(`/api/approvals/${ap.id}/approve`).send({}).expect(201)
    ).body;
    expect(approved).toMatchObject({
      status: 'DONE',
      result: { rows: [{ n: 3 }] },
    });

    // Removing a source is audited and cuts access
    await owner.delete(`/api/data-sources/${shop.id}`).expect(200);
    expect(
      (
        await run(
          analyst,
          'mock:call database_query {"source":"shop","sql":"SELECT 1"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/not available/);
    const audit = (await owner.get('/api/audit-logs').expect(200)).body.map(
      (e: any) => e.action,
    );
    expect(audit).toEqual(
      expect.arrayContaining(['data_source.created', 'data_source.deleted']),
    );
  }, 40_000);

  it('policies: allowed email domains and API hosts, also when a person edits an approval', async () => {
    const agent = await newAgent({
      tools: ['send_email', 'http_request'],
      allowedEmailDomains: ['example.com'],
      allowedApiHosts: ['api.example.com'],
    });
    expect(
      (
        await run(
          agent,
          'mock:call send_email {"to":"x@evil.org","subject":"s","body":"b"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/may only email these domains: example.com/);
    expect(
      (
        await run(
          agent,
          'mock:call http_request {"method":"GET","url":"https://evil.org/x"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/may only call these hosts/);
    expect(
      (
        await run(
          agent,
          'mock:call http_request {"method":"POST","url":"https://evil.org/x","body":"{}"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/may only call these hosts/);

    const ok = await run(
      agent,
      'mock:call send_email {"to":"boss@example.com","subject":"Hi","body":"b"}',
    ).expect(201);
    expect(ok.body.text).toContain('waiting_for_approval');
    const pending = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body.find((a: any) => a.agentId === agent);
    // A person cannot edit it into something the policy forbids.
    const edit = await owner
      .post(`/api/approvals/${pending.id}/approve`)
      .send({ input: { to: 'boss@evil.org', subject: 'Hi', body: 'b' } })
      .expect(400);
    expect(edit.body.message).toMatch(/may only email/);
    expect(
      (await owner.get('/api/approvals?status=PENDING').expect(200)).body.some(
        (a: any) => a.id === pending.id,
      ),
    ).toBe(true); // still waiting
  });

  it('a workflow interrupted by a server restart is paused, not lost, and finishes on Resume', async () => {
    const db = app.get(PrismaService);
    const me = (await owner.get('/api/auth/me').expect(200)).body;
    const agent = await newAgent();
    // The state a run is in when the server stops in the middle of step 2.
    const interrupted = await db.workflowRun.create({
      data: {
        organizationId: me.organization.id,
        userId: me.user.id,
        name: 'Interrupted run',
        input: 'Please run this test workflow.',
        status: 'RUNNING',
        steps: {
          create: [
            {
              index: 0,
              agentId: agent,
              agentName: 'A',
              name: 'First',
              instruction: 'mock:wait 1',
              status: 'DONE',
              output: 'FIRST STEP WORK',
            },
            {
              index: 1,
              agentId: agent,
              agentName: 'A',
              name: 'Second',
              instruction: 'Finish it.',
              status: 'RUNNING',
              startedAt: new Date(),
            },
          ],
        },
      },
    });
    // Starting the app again is what a restart does.
    const again = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app2 = again.createNestApplication();
    await app2.init();
    await app2.close();

    const paused = await getRun(interrupted.id);
    expect(paused.status).toBe('PAUSED');
    expect(paused.pausedReason).toMatch(/server restart/);
    expect(paused.steps.map((st: any) => st.status)).toEqual([
      'DONE',
      'PENDING',
    ]);

    await owner.post(`/api/workflow-runs/${interrupted.id}/resume`).expect(201);
    const done = await until(interrupted.id, (r) => r.status === 'DONE');
    expect(done.output).toContain('FIRST STEP WORK'); // step 1 was not run again; its work was kept
  }, 30_000);
});
