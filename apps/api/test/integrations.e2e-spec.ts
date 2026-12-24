import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';
import { startMcpServer } from './helpers/mcp-server.js';

const stamp = Date.now();
const SLACK = 'https://hooks.slack.com/services/T000/B000/secretsecret';

describe('Phase 6: integrations, MCP servers and Slack (e2e)', () => {
  let app: INestApplication;
  const client = () => request.agent(app.getHttpServer());
  let owner: ReturnType<typeof request.agent>;
  let operator: ReturnType<typeof request.agent>;
  let mcp: Awaited<ReturnType<typeof startMcpServer>>;
  let modelId: string;
  let toolsId: string;
  let slackId: string;
  const slackPosts: { url: string; body: string }[] = [];
  const realFetch = globalThis.fetch;

  const newAgent = async (extra: Record<string, unknown>) =>
    (
      await owner
        .post('/api/agents')
        .send({
          name: `Agent ${Math.random().toString(36).slice(2, 7)}`,
          role: 'tester',
          instructions: 'Test.',
          aiModelId: modelId,
          ...extra,
        })
        .expect(201)
    ).body.id as string;
  const run = (agentId: string, message: string) =>
    owner.post(`/api/agents/${agentId}/run`).send({ message });

  beforeAll(async () => {
    process.env.MCP_ALLOW_PRIVATE = 'true';
    mcp = await startMcpServer();
    // Slack is faked: nothing leaves the test. Everything else (the local MCP server) uses the real network.
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.startsWith('https://hooks.slack.com/')) {
        slackPosts.push({ url, body: String(init?.body) });
        return new Response('ok', { status: 200 });
      }
      return realFetch(input, init);
    }) as typeof fetch;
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
    owner = client();
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: `in-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Integrations',
      })
      .expect(201);
    const provider = await owner
      .post('/api/providers')
      .send({ name: 'Mock', type: 'mock' })
      .expect(201);
    await owner
      .post(`/api/providers/${provider.body.id}/sync-models`)
      .expect(201);
    modelId = (await owner.get('/api/models').expect(200)).body[0].id;
    await owner
      .post('/api/organization/members')
      .send({
        email: `ino-${stamp}@test.local`,
        name: 'Operator',
        password: 'member-pass-1',
        role: 'OPERATOR',
      })
      .expect(201);
    operator = client();
    await operator
      .post('/api/auth/login')
      .send({ email: `ino-${stamp}@test.local`, password: 'member-pass-1' })
      .expect(200);
  }, 90_000);
  afterAll(async () => {
    globalThis.fetch = realFetch;
    delete process.env.MCP_ALLOW_PRIVATE;
    await app.close();
    await mcp.close();
  });

  it('administrators connect an MCP server; secrets are never shown again', async () => {
    const bad = (body: object) => owner.post('/api/integrations').send(body);
    await bad({ type: 'mcp', name: 'tools', url: 'not a url' }).expect(400);
    await bad({ type: 'mcp', name: 'x', url: mcp.url }).expect(400);
    await operator
      .post('/api/integrations')
      .send({ type: 'mcp', name: 'tools', url: mcp.url })
      .expect(403);
    const created = (
      await bad({
        type: 'mcp',
        name: 'tools',
        url: mcp.url,
        headers: { 'x-api-key': 'wrong' },
        requireApproval: false,
      }).expect(201)
    ).body;
    toolsId = created.id;
    expect(created).toMatchObject({
      type: 'mcp',
      name: 'tools',
      hasSecret: true,
      requireApproval: false,
      tools: [],
    });
    expect(JSON.stringify(created)).not.toContain('wrong');
    await bad({ type: 'mcp', name: 'tools', url: mcp.url }).expect(409);

    // Wrong key: the check fails with a readable reason.
    const failed = (
      await owner.post(`/api/integrations/${toolsId}/check`).expect(201)
    ).body;
    expect(failed.ok).toBe(false);
    expect(
      (await owner.get('/api/integrations').expect(200)).body[0].lastError,
    ).toBeTruthy();

    await owner
      .patch(`/api/integrations/${toolsId}`)
      .send({ headers: { 'x-api-key': 'secret-key' } })
      .expect(200);
    const ok = (
      await owner.post(`/api/integrations/${toolsId}/check`).expect(201)
    ).body;
    expect(ok.ok).toBe(true);
    expect(ok.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      'add',
      'echo',
      'fail',
    ]);
    const seen = (await operator.get('/api/integrations').expect(200)).body[0];
    expect(seen).toMatchObject({ lastError: null, tools: expect.any(Array) });
    expect(JSON.stringify(seen)).not.toContain('secret-key');
    await operator.post(`/api/integrations/${toolsId}/check`).expect(403);
  });

  it('private and unsafe addresses are refused unless explicitly allowed for development', async () => {
    process.env.MCP_ALLOW_PRIVATE = 'false';
    await owner
      .post('/api/integrations')
      .send({ type: 'mcp', name: 'local', url: 'http://127.0.0.1:9/mcp' })
      .expect(400);
    await owner
      .post('/api/integrations')
      .send({ type: 'mcp', name: 'meta', url: 'http://169.254.169.254/' })
      .expect(400);
    process.env.MCP_ALLOW_PRIVATE = 'true';
    await owner
      .post('/api/integrations')
      .send({
        type: 'slack',
        name: 'bad',
        url: 'https://evil.example.com/services/x',
      })
      .expect(400);
    await owner
      .post('/api/integrations')
      .send({
        type: 'slack',
        name: 'bad',
        url: 'http://hooks.slack.com/services/x',
      })
      .expect(400);
    await owner
      .post('/api/integrations')
      .send({
        type: 'slack',
        name: 'bad',
        url: 'https://hooks.slack.com/other',
      })
      .expect(400);
  });

  it('an agent uses MCP tools only from the integrations it was given', async () => {
    const withTools = await newAgent({ integrationIds: [toolsId] });
    const echoed = await run(
      withTools,
      'mock:call tools__echo {"text":"hello mcp"}',
    ).expect(201);
    expect(echoed.body.text).toContain('echo: hello mcp');
    expect(echoed.body.meta.steps[0]).toMatchObject({
      tool: 'tools__echo',
      ok: true,
    });
    expect(
      (await run(withTools, 'mock:call tools__add {"a":2,"b":40}').expect(201))
        .body.text,
    ).toContain('42');
    expect(
      (await run(withTools, 'mock:call tools__fail {}').expect(201)).body.text,
    ).toContain('the tool broke');
    expect(mcp.calls.map((c) => c.tool)).toEqual(['echo', 'add']);

    const without = await newAgent({});
    expect(
      (await run(without, 'mock:call tools__echo {"text":"x"}').expect(201))
        .body.text,
    ).toMatch(/not available/);
    expect(
      (await owner.get(`/api/agents/${withTools}`).expect(200)).body.versions[0]
        .integrationIds,
    ).toEqual([toolsId]);
    await owner
      .post('/api/agents')
      .send({
        name: 'Too many',
        role: 'tester',
        instructions: 'x',
        aiModelId: modelId,
        integrationIds: Array.from({ length: 6 }, (_, i) => `i${i}`),
      })
      .expect(400);
  });

  it('with approval required, a call waits; approving carries it out, once', async () => {
    await owner
      .patch(`/api/integrations/${toolsId}`)
      .send({ requireApproval: true })
      .expect(200);
    const agent = await newAgent({ integrationIds: [toolsId] });
    const before = mcp.calls.length;
    const waiting = await run(
      agent,
      'mock:call tools__echo {"text":"needs a human"}',
    ).expect(201);
    expect(waiting.body.text).toContain('waiting_for_approval');
    expect(mcp.calls.length).toBe(before);
    const pending = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body.filter((a: { tool: string }) => a.tool === 'mcp_call');
    expect(pending[0]).toMatchObject({
      risk: 'high',
      summary: expect.stringContaining('echo on tools'),
    });
    const done = (
      await owner
        .post(`/api/approvals/${pending[0].id}/approve`)
        .send({})
        .expect(201)
    ).body;
    expect(done.status).toBe('DONE');
    expect(done.result).toMatchObject({ result: 'echo: needs a human' });
    expect(mcp.calls.length).toBe(before + 1);
    await owner
      .post(`/api/approvals/${pending[0].id}/approve`)
      .send({})
      .expect(409);

    // An approver cannot redirect the call to an integration the agent does not have.
    await owner
      .post('/api/integrations')
      .send({
        type: 'mcp',
        name: 'other',
        url: mcp.url,
        headers: { 'x-api-key': 'secret-key' },
      })
      .expect(201);
    await run(agent, 'mock:call tools__echo {"text":"again"}').expect(201);
    const second = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body.find((a: { tool: string }) => a.tool === 'mcp_call');
    await owner
      .post(`/api/approvals/${second.id}/approve`)
      .send({
        input: {
          server: 'other',
          tool: 'echo',
          arguments: { text: 'redirected' },
        },
      })
      .expect(400);
    await owner
      .post(`/api/approvals/${second.id}/reject`)
      .send({ note: 'no' })
      .expect(201);
  });

  it('Slack: posts only to the saved webhook, with approval by default', async () => {
    const created = (
      await owner
        .post('/api/integrations')
        .send({ type: 'slack', name: 'team-chat', url: SLACK })
        .expect(201)
    ).body;
    slackId = created.id;
    expect(created).toMatchObject({
      type: 'slack',
      requireApproval: true,
      hasSecret: true,
    });
    expect(JSON.stringify(created)).not.toContain('secretsecret');
    expect(
      (
        await owner
          .post(`/api/integrations/${slackId}/test-message`)
          .expect(201)
      ).body,
    ).toEqual({ ok: true });
    expect(slackPosts).toHaveLength(1);
    expect(slackPosts[0].url).toBe(SLACK);
    expect(JSON.parse(slackPosts[0].body).text).toContain('test message');

    const agent = await newAgent({ integrationIds: [slackId] });
    const waiting = await run(
      agent,
      'mock:call send_slack {"integration":"team-chat","text":"Deploy finished"}',
    ).expect(201);
    expect(waiting.body.text).toContain('waiting_for_approval');
    expect(slackPosts).toHaveLength(1);
    const pending = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body.find((a: { tool: string }) => a.tool === 'send_slack');
    expect(pending.summary).toContain('Deploy finished');
    expect(
      (
        await owner
          .post(`/api/approvals/${pending.id}/approve`)
          .send({
            input: {
              integration: 'team-chat',
              text: 'Deploy finished (edited)',
            },
          })
          .expect(201)
      ).body.status,
    ).toBe('DONE');
    expect(slackPosts).toHaveLength(2);
    expect(JSON.parse(slackPosts[1].body).text).toBe(
      'Deploy finished (edited)',
    );

    expect(
      (
        await run(
          agent,
          'mock:call send_slack {"integration":"nope","text":"x"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/Choose one of the Slack connections/);
    // Without approval: runs at once.
    await owner
      .patch(`/api/integrations/${slackId}`)
      .send({ requireApproval: false })
      .expect(200);
    expect(
      (
        await run(
          agent,
          'mock:call send_slack {"integration":"team-chat","text":"straight through"}',
        ).expect(201)
      ).body.text,
    ).toContain('"sent":true');
    expect(slackPosts).toHaveLength(3);
    // Switched off: gone for the agent.
    await owner
      .patch(`/api/integrations/${slackId}`)
      .send({ enabled: false })
      .expect(200);
    expect(
      (
        await run(
          agent,
          'mock:call send_slack {"integration":"team-chat","text":"x"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/not available/);
    expect(slackPosts).toHaveLength(3);
  });

  it('"approve everything" makes even trusted integrations wait, and workspaces stay apart', async () => {
    await owner
      .patch(`/api/integrations/${toolsId}`)
      .send({ requireApproval: false })
      .expect(200);
    const strict = await newAgent({
      integrationIds: [toolsId],
      approveAllActions: true,
    });
    const before = mcp.calls.length;
    expect(
      (await run(strict, 'mock:call tools__echo {"text":"strict"}').expect(201))
        .body.text,
    ).toContain('waiting_for_approval');
    expect(mcp.calls.length).toBe(before);

    const other = client();
    await other
      .post('/api/auth/register')
      .send({
        name: 'Other',
        email: `in-o-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Other',
      })
      .expect(201);
    expect((await other.get('/api/integrations').expect(200)).body).toEqual([]);
    await other.post(`/api/integrations/${toolsId}/check`).expect(404);
    await other.delete(`/api/integrations/${toolsId}`).expect(404);
    await other
      .patch(`/api/integrations/${toolsId}`)
      .send({ enabled: false })
      .expect(404);

    await owner.delete(`/api/integrations/${toolsId}`).expect(200);
    const log = (
      await owner.get('/api/audit-logs?take=100').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(log).toEqual(
      expect.arrayContaining([
        'integration.created',
        'integration.updated',
        'integration.checked',
        'integration.deleted',
      ]),
    );
  });
});
