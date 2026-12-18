import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';

// A valid 1×1 PNG.
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('Images: upload, serve and send to models (e2e)', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let mockModelId: string;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    owner = request.agent(app.getHttpServer());
    await owner.post('/api/auth/register')
      .send({ name: 'Owner', email: `img-${Date.now()}@test.local`, password: 'password123', organizationName: 'Img' }).expect(201);
    const provider = await owner.post('/api/providers').send({ name: 'Mock', type: 'mock' }).expect(201);
    await owner.post(`/api/providers/${provider.body.id}/sync-models`).expect(201);
    mockModelId = (await owner.get('/api/models').expect(200)).body[0].id;
  });
  afterAll(() => app.close());

  it('accepts real images only and serves them back to the same organization', async () => {
    const up = await owner.post('/api/attachments').send({ fileName: 'dot.png', data: `data:image/png;base64,${PNG_1PX}` }).expect(201);
    expect(up.body).toMatchObject({ mediaType: 'image/png', fileName: 'dot.png' });
    const served = await owner.get(`/api/attachments/${up.body.id}`).expect(200);
    expect(served.headers['content-type']).toBe('image/png');
    expect(Buffer.from(served.body).toString('base64')).toBe(PNG_1PX);

    // A text file renamed to .png is refused: the bytes decide, not the name.
    await owner.post('/api/attachments').send({ fileName: 'fake.png', data: Buffer.from('hello, not an image').toString('base64') }).expect(400);

    // Another organization cannot read it.
    const other = request.agent(app.getHttpServer());
    await other.post('/api/auth/register')
      .send({ name: 'Other', email: `img-other-${Date.now()}@test.local`, password: 'password123', organizationName: 'Other' }).expect(201);
    await other.get(`/api/attachments/${up.body.id}`).expect(404);
  });

  it('sends images with the message, keeps them on the chat, and reuses the latest image on follow-ups', async () => {
    const up = await owner.post('/api/attachments').send({ fileName: 'dot.png', data: PNG_1PX }).expect(201);
    const agent = await owner.post('/api/agents').send({ name: 'Image Studio', role: 'an image analyst', instructions: 'Look closely.', aiModelId: mockModelId }).expect(201);

    const first = await owner.post(`/api/agents/${agent.body.id}/run`).send({ message: 'What is this?', attachmentIds: [up.body.id] }).expect(201);
    expect(first.body.text).toContain('[with 1 image(s)]');
    expect(first.body.images).toEqual([]);
    expect(first.body.inputTokens).toBeGreaterThan(0);

    const followUp = await owner.post(`/api/agents/${agent.body.id}/run`).send({ message: 'Now describe the colours', conversationId: first.body.conversationId }).expect(201);
    expect(followUp.body.text).toContain('[with 1 image(s)]'); // the earlier image is sent again

    const convo = await owner.get(`/api/conversations/${first.body.conversationId}`).expect(200);
    expect(convo.body.messages[0].attachments).toEqual([up.body.id]);
  });

  it('refuses images when none of the agent\'s models can see them', async () => {
    const blind = await owner.post('/api/providers')
      .send({ name: 'Text only', type: 'openai_compatible', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x' }).expect(201);
    const textModel = await owner.post('/api/models').send({ providerId: blind.body.id, modelId: 'text-only-model' }).expect(201);
    expect(textModel.body.supportsVision).toBe(false);
    const agent = await owner.post('/api/agents').send({ name: 'Writer', role: 'a writer', instructions: 'Write.', aiModelId: textModel.body.id }).expect(201);
    const up = await owner.post('/api/attachments').send({ fileName: 'dot.png', data: PNG_1PX }).expect(201);
    const res = await owner.post(`/api/agents/${agent.body.id}/run`).send({ message: 'Describe', attachmentIds: [up.body.id] }).expect(400);
    expect(res.body.message).toContain('can read images');
  });
});
