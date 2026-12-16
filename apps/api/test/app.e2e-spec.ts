import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';

describe('Auth, roles and audit (e2e)', () => {
  let app: INestApplication;
  const email = `owner-${Date.now()}@test.local`;

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.use(cookieParser());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.init();
  });
  afterAll(() => app.close());

  it('rejects unauthenticated requests', () =>
    request(app.getHttpServer()).get('/api/auth/me').expect(401));

  it('registers an owner, enforces roles, and writes the audit log', async () => {
    const owner = request.agent(app.getHttpServer());
    await owner.post('/api/auth/register')
      .send({ name: 'Owner', email, password: 'password123', organizationName: 'Acme' }).expect(201);
    const me = await owner.get('/api/auth/me').expect(200);
    expect(me.body.role).toBe('OWNER');

    const viewerEmail = `viewer-${Date.now()}@test.local`;
    await owner.post('/api/organization/members')
      .send({ email: viewerEmail, role: 'VIEWER', name: 'Viewer', password: 'password123' }).expect(201);

    const viewer = request.agent(app.getHttpServer());
    await viewer.post('/api/auth/login').send({ email: viewerEmail, password: 'password123' }).expect(200);
    await viewer.get('/api/audit-logs').expect(403);

    const logs = await owner.get('/api/audit-logs').expect(200);
    const actions = logs.body.map((l: { action: string }) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['auth.register', 'org.member.added', 'auth.login']));
  });
});
