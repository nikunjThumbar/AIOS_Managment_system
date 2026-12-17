import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';

describe('Tasks: routing, running and attention (e2e)', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    owner = request.agent(app.getHttpServer());
    await owner.post('/api/auth/register')
      .send({ name: 'Owner', email: `tasks-${Date.now()}@test.local`, password: 'password123', organizationName: 'Tasks' }).expect(201);
  });
  afterAll(() => app.close());

  async function waitDone(id: string) {
    for (let i = 0; i < 50; i++) {
      const t = await owner.get(`/api/tasks/${id}`).expect(200);
      if (t.body.status !== 'RUNNING' && t.body.status !== 'ROUTING') return t.body;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('task did not finish');
  }

  it('routes a task to the matching specialist, runs it, and flags urgent work', async () => {
    const provider = await owner.post('/api/providers').send({ name: 'Mock', type: 'mock' }).expect(201);
    await owner.post(`/api/providers/${provider.body.id}/sync-models`).expect(201);
    const modelId = (await owner.get('/api/models').expect(200)).body[0].id;
    for (const name of ['PHP & Laravel Developer', 'Shopify Developer', 'Full-Stack Developer'])
      await owner.post('/api/agents').send({ name, role: `a ${name}`, instructions: 'Do the task.', aiModelId: modelId }).expect(201);

    const created = await owner.post('/api/tasks').send({ description: 'URGENT: the Shopify checkout Liquid snippet is broken' }).expect(201);
    expect(created.body).toMatchObject({ status: 'RUNNING', priority: 'high', routedBy: 'keyword rules' });
    expect(created.body.agent.name).toBe('Shopify Developer');

    const done = await waitDone(created.body.id);
    expect(done.status).toBe('DONE');
    expect(done.result).toContain('You said: URGENT');
    expect(done.conversationId).toBeTruthy();

    // Urgent open work and failures show up under "needs attention"; finished urgent work does not.
    const php = await owner.post('/api/tasks').send({ description: 'Add a Laravel validation rule for phone numbers' }).expect(201);
    expect(php.body.agent.name).toBe('PHP & Laravel Developer');
    await waitDone(php.body.id);
    const summary = await owner.get('/api/tasks/summary').expect(200);
    expect(summary.body).toMatchObject({ total: 2, done: 2, failed: 0, urgentOpen: 0 });
    expect(summary.body.needsAttention).toHaveLength(0);

    // Viewers can see tasks but not create them.
    const viewerEmail = `tasks-viewer-${Date.now()}@test.local`;
    await owner.post('/api/organization/members').send({ email: viewerEmail, role: 'VIEWER', name: 'Viewer', password: 'password123' }).expect(201);
    const viewer = request.agent(app.getHttpServer());
    await viewer.post('/api/auth/login').send({ email: viewerEmail, password: 'password123' }).expect(200);
    await viewer.get('/api/tasks').expect(200);
    await viewer.post('/api/tasks').send({ description: 'Try to create a task' }).expect(403);
  });
});
