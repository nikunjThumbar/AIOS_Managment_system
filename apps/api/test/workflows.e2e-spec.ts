import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';

describe('Workflows: several agents on one task (e2e)', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  const agentIds: Record<string, string> = {};

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    owner = request.agent(app.getHttpServer());
    await owner.post('/api/auth/register')
      .send({ name: 'Owner', email: `wf-${Date.now()}@test.local`, password: 'password123', organizationName: 'WF' }).expect(201);
    const provider = await owner.post('/api/providers').send({ name: 'Mock', type: 'mock' }).expect(201);
    await owner.post(`/api/providers/${provider.body.id}/sync-models`).expect(201);
    const modelId = (await owner.get('/api/models').expect(200)).body[0].id;
    for (const name of ['Researcher', 'Technical Writer', 'Shopify Developer', 'QA & Test Engineer']) {
      const a = await owner.post('/api/agents').send({ name, role: `a ${name}`, instructions: 'Do your part.', aiModelId: modelId }).expect(201);
      agentIds[name] = a.body.id;
    }
  });
  afterAll(() => app.close());

  async function waitRun(id: string) {
    for (let i = 0; i < 80; i++) {
      const r = await owner.get(`/api/workflow-runs/${id}`).expect(200);
      if (r.body.status !== 'RUNNING') return r.body;
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error('run did not finish');
  }

  it('runs steps in order, passing each agent the work so far', async () => {
    const wf = await owner.post('/api/workflows').send({
      name: 'Two-step', steps: [
        { agentId: agentIds['Researcher'], name: 'Research', instruction: 'Find the facts.' },
        { agentId: agentIds['Technical Writer'], name: 'Write', instruction: 'Write it up.' },
      ],
    }).expect(201);
    const started = await owner.post(`/api/workflows/${wf.body.id}/run`).send({ input: 'Explain solid-state batteries' }).expect(201);
    const run = await waitRun(started.body.id);

    expect(run.status).toBe('DONE');
    expect(run.steps.map((s: { status: string }) => s.status)).toEqual(['DONE', 'DONE']);
    // The mock echoes its input, so step 2's output shows it received step 1's work and the final-step note.
    expect(run.steps[1].output).toContain('### Step 1: Research (Researcher)');
    expect(run.steps[1].output).toContain('You are the final step');
    expect(run.output).toBe(run.steps[1].output);
  });

  it('rejects steps that use agents from nowhere', async () => {
    await owner.post('/api/workflows')
      .send({ name: 'Bad', steps: [{ agentId: 'nope', name: 'X step', instruction: 'Do something' }] }).expect(400);
  });

  it('adds starter workflows whose agents exist, and reports the rest', async () => {
    const r = await owner.post('/api/workflows/starters').expect(201);
    expect(r.body.created).toEqual(expect.arrayContaining(['Research report', 'Shopify fix']));
    expect(r.body.missing.join(' ')).toContain('Build a feature');
    const again = await owner.post('/api/workflows/starters').expect(201);
    expect(again.body.created).toHaveLength(0);
  });

  it('runs a task through a saved workflow and reports back to the task', async () => {
    const wf = (await owner.get('/api/workflows').expect(200)).body.find((w: { name: string }) => w.name === 'Shopify fix');
    const task = await owner.post('/api/tasks').send({ description: 'Cart total does not update after removing an item', workflowId: wf.id }).expect(201);
    expect(task.body.workflowRunId).toBeTruthy();
    expect(task.body.routerReason).toContain('Shopify fix');

    await waitRun(task.body.workflowRunId);
    const done = (await owner.get(`/api/tasks/${task.body.id}`).expect(200)).body;
    expect(done.status).toBe('DONE');
    expect(done.agent.name).toBe('QA & Test Engineer'); // the last step's agent owns the result
    expect(done.result).toContain('### Step 1: Diagnose & fix (Shopify Developer)');
    expect(done.conversationId).toBeTruthy();
  });

  it('marks later steps skipped when a run is cancelled', async () => {
    const wf = (await owner.get('/api/workflows').expect(200)).body.find((w: { name: string }) => w.name === 'Two-step');
    const started = await owner.post(`/api/workflows/${wf.id}/run`).send({ input: 'Cancel me please' }).expect(201);
    await owner.post(`/api/workflow-runs/${started.body.id}/cancel`).expect((res) => {
      // The mock may finish before the cancel lands; both outcomes are valid.
      if (![201, 400].includes(res.status)) throw new Error(`unexpected ${res.status}`);
    });
    const run = await waitRun(started.body.id);
    expect(['CANCELLED', 'DONE']).toContain(run.status);
    if (run.status === 'CANCELLED') expect(run.steps.some((s: { status: string }) => s.status === 'SKIPPED')).toBe(true);
  });
});
