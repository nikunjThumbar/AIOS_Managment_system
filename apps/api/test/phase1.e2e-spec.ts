import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';

describe('Phase 1: providers, models, agents, gateway (e2e)', () => {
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
      .send({ name: 'Owner', email: `p1-${Date.now()}@test.local`, password: 'password123', organizationName: 'P1' }).expect(201);
  });
  afterAll(() => app.close());

  it('runs an agent through the gateway, versions it, enforces lifecycle, and logs usage', async () => {
    const provider = await owner.post('/api/providers').send({ name: 'Mock', type: 'mock', apiKey: 'secret-value' }).expect(201);
    expect(provider.body.hasApiKey).toBe(true);
    expect(provider.body.apiKeyEnc).toBeUndefined();

    await owner.post(`/api/providers/${provider.body.id}/sync-models`).expect(201);
    const models = await owner.get('/api/models').expect(200);
    const modelId = models.body[0].id;
    // Custom models can be added by hand and deleted while unused.
    const custom = await owner.post('/api/models')
      .send({ providerId: provider.body.id, modelId: 'my-custom-model', displayName: 'My model', inputPricePerM: 0.5 }).expect(201);
    await owner.post('/api/models').send({ providerId: provider.body.id, modelId: 'my-custom-model' }).expect(400);
    await owner.delete(`/api/models/${custom.body.id}`).expect(200);

    await owner.patch(`/api/models/${modelId}`).send({ inputPricePerM: 1, outputPricePerM: 2 }).expect(200);

    const agent = await owner.post('/api/agents')
      .send({ name: 'Researcher', role: 'a research assistant', instructions: 'Be thorough.', aiModelId: modelId }).expect(201);
    const id = agent.body.id;

    const run = await owner.post(`/api/agents/${id}/run`).send({ message: 'hello' }).expect(201);
    expect(run.body.text).toContain('You said: hello');
    expect(run.body.version).toBe(1);
    expect(run.body.costUsd).toBeGreaterThan(0);

    // The chat is saved and can be continued and reopened.
    const convoId = run.body.conversationId;
    await owner.post(`/api/agents/${id}/run`).send({ message: 'again', conversationId: convoId }).expect(201);
    const convo = await owner.get(`/api/conversations/${convoId}`).expect(200);
    expect(convo.body.messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect((await owner.get(`/api/conversations?agentId=${id}`)).body).toHaveLength(1);

    // Web search is only allowed on Gemini models.
    await owner.post(`/api/agents/${id}/versions`).send({ instructions: 'x', aiModelId: modelId, webSearch: true }).expect(400);
    await owner.post(`/api/agents/${id}/versions`).send({ instructions: 'Cite sources.', aiModelId: modelId }).expect(201);
    expect((await owner.get(`/api/agents/${id}`)).body.versions).toHaveLength(2);

    await owner.post(`/api/agents/${id}/status`).send({ status: 'ACTIVE' }).expect(201);
    await owner.post(`/api/agents/${id}/status`).send({ status: 'PAUSED' }).expect(201);
    await owner.post(`/api/agents/${id}/run`).send({ message: 'x' }).expect(409);
    await owner.post(`/api/agents/${id}/status`).send({ status: 'DRAFT' }).expect(409);

    // Fallback: a broken main model hands over to the backup, and both attempts are logged.
    const broken = await owner.post('/api/providers')
      .send({ name: 'Broken', type: 'openai_compatible', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x' }).expect(201);
    const brokenModel = await owner.post('/api/models').send({ providerId: broken.body.id, modelId: 'offline-model' }).expect(201);
    const fb = await owner.post('/api/agents')
      .send({ name: 'Fallback test', role: 'a tester', instructions: 'Reply.', aiModelId: brokenModel.body.id, fallbackModelIds: [modelId] })
      .expect(201);
    const fbRun = await owner.post(`/api/agents/${fb.body.id}/run`).send({ message: 'ping' }).expect(201);
    expect(fbRun.body.text).toContain('You said: ping');
    expect(fbRun.body.fallbacks).toHaveLength(1);
    expect(fbRun.body.fallbacks[0]).toContain('offline-model');

    const usage = await owner.get('/api/usage/summary').expect(200);
    expect(usage.body.calls).toBe(4); // 2 Researcher runs + failed and fallback attempts
    expect(usage.body.byAgent.map((r: { name: string }) => r.name)).toContain('Researcher');
    expect(usage.body.errors).toBe(1);
  });
});
