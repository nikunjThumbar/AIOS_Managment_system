import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import nodemailer from 'nodemailer';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';

// No real mail leaves this test: the transport is replaced by a recorder.
vi.mock('nodemailer', () => {
  const sendMail = vi.fn().mockResolvedValue({ messageId: 'test-message-id' });
  return { default: { createTransport: vi.fn(() => ({ sendMail })) } };
});

const stamp = Date.now();

describe('Phase 5: expenses and alert emails (e2e, mail transport faked)', () => {
  let app: INestApplication;
  let db: PrismaService;
  const client = () => request.agent(app.getHttpServer());
  let owner: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let orgId: string;
  let modelId: string;
  const sendMail = () =>
    (
      nodemailer.createTransport('x') as unknown as {
        sendMail: ReturnType<typeof vi.fn>;
      }
    ).sendMail;

  beforeAll(async () => {
    process.env.SMTP_URL = 'smtp://localhost:2525';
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
        email: `ex-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Expenses',
      })
      .expect(201);
    orgId = (
      await db.membership.findFirstOrThrow({
        where: { user: { email: `ex-${stamp}@test.local` } },
      })
    ).organizationId;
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
        email: `exv-${stamp}@test.local`,
        name: 'Viewer',
        password: 'member-pass-1',
        role: 'VIEWER',
      })
      .expect(201);
    viewer = client();
    await viewer
      .post('/api/auth/login')
      .send({ email: `exv-${stamp}@test.local`, password: 'member-pass-1' })
      .expect(200);
  }, 60_000);
  afterAll(() => app.close());

  it('records subscriptions and one-off costs, with totals; only admins change them', async () => {
    const add = (body: object) => owner.post('/api/cost/expenses').send(body);
    const hosting = (
      await add({
        name: 'Hosting',
        vendor: 'Acme Cloud',
        amountUsd: 20,
        period: 'monthly',
      }).expect(201)
    ).body;
    await add({ name: 'Domain', amountUsd: 120, period: 'yearly' }).expect(201);
    await add({ name: 'Laptop', amountUsd: 900, period: 'one_time' }).expect(
      201,
    );
    await add({ name: 'x', amountUsd: 5, period: 'monthly' }).expect(400);
    await add({ name: 'Free', amountUsd: 0, period: 'monthly' }).expect(400);
    await add({ name: 'Weekly', amountUsd: 5, period: 'weekly' }).expect(400);
    await viewer
      .post('/api/cost/expenses')
      .send({ name: 'Sneaky', amountUsd: 5, period: 'monthly' })
      .expect(403);
    await db.modelCall.create({
      data: {
        organizationId: orgId,
        aiModelId: modelId,
        source: 'test',
        status: 'ok',
        costUsd: 3,
      },
    });

    const list = (await viewer.get('/api/cost/expenses').expect(200)).body;
    expect(list.items).toHaveLength(3);
    expect(list.monthlyRecurringUsd).toBeCloseTo(30);
    expect(list.thisMonthSubscriptionsUsd).toBeCloseTo(1040);
    expect(list.modelUsageUsd).toBeGreaterThanOrEqual(3);
    expect(list.totalThisMonthUsd).toBeCloseTo(
      list.thisMonthSubscriptionsUsd + list.modelUsageUsd,
    );

    await owner
      .patch(`/api/cost/expenses/${hosting.id}`)
      .send({ active: false })
      .expect(200);
    expect(
      (await owner.get('/api/cost/expenses').expect(200)).body
        .monthlyRecurringUsd,
    ).toBeCloseTo(10);
    await owner
      .patch(`/api/cost/expenses/${hosting.id}`)
      .send({ amountUsd: 25, active: true, vendor: '' })
      .expect(200);
    await viewer
      .patch(`/api/cost/expenses/${hosting.id}`)
      .send({ amountUsd: 1 })
      .expect(403);
    await viewer.delete(`/api/cost/expenses/${hosting.id}`).expect(403);
    await owner.delete(`/api/cost/expenses/${hosting.id}`).expect(200);
    await owner.delete(`/api/cost/expenses/${hosting.id}`).expect(404);

    const other = client();
    await other
      .post('/api/auth/register')
      .send({
        name: 'Other',
        email: `ex-o-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Other',
      })
      .expect(201);
    expect(
      (await other.get('/api/cost/expenses').expect(200)).body.items,
    ).toEqual([]);
    const domain = list.items.find(
      (e: { name: string }) => e.name === 'Domain',
    );
    await other
      .patch(`/api/cost/expenses/${domain.id}`)
      .send({ amountUsd: 1 })
      .expect(404);
    await other.delete(`/api/cost/expenses/${domain.id}`).expect(404);
    const log = (
      await owner.get('/api/audit-logs?take=100').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(log).toEqual(
      expect.arrayContaining([
        'expense.created',
        'expense.updated',
        'expense.deleted',
      ]),
    );
  });

  it('emails new alerts to owners and admins once per period, and only when switched on', async () => {
    await db.modelCall.create({
      data: {
        organizationId: orgId,
        aiModelId: modelId,
        source: 'test',
        status: 'ok',
        costUsd: 10,
      },
    });
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 5 })
      .expect(200);
    expect(
      (await viewer.get('/api/monitoring/alert-settings').expect(200)).body,
    ).toEqual({ emails: false, emailServerConfigured: true });
    await viewer
      .put('/api/monitoring/alert-settings')
      .send({ emails: true })
      .expect(403);
    await viewer.post('/api/monitoring/alerts/send').expect(403);

    // Switched off: nothing is sent.
    expect(
      (await owner.post('/api/monitoring/alerts/send').expect(201)).body,
    ).toEqual({ sent: [], skipped: 'off' });
    expect(sendMail()).not.toHaveBeenCalled();

    await owner
      .put('/api/monitoring/alert-settings')
      .send({ emails: true })
      .expect(200);
    const first = (await owner.post('/api/monitoring/alerts/send').expect(201))
      .body;
    expect(first.sent).toContain('budget-over');
    expect(sendMail()).toHaveBeenCalledTimes(1);
    const mail = sendMail().mock.calls[0][0] as {
      to: string;
      subject: string;
      text: string;
    };
    expect(mail.to).toBe(`ex-${stamp}@test.local`); // the owner, not the viewer
    expect(mail.subject).toMatch(/critical alert: Monthly budget used up/);
    expect(mail.text).toContain('Spent $');

    // Asked again, nothing new: no second email.
    expect(
      (await owner.post('/api/monitoring/alerts/send').expect(201)).body.sent,
    ).toEqual([]);
    expect(sendMail()).toHaveBeenCalledTimes(1);

    // A different alert is new and gets its own email.
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 1000 })
      .expect(200);
    await db.modelCall.createMany({
      data: Array.from({ length: 6 }, () => ({
        organizationId: orgId,
        aiModelId: modelId,
        agentId: null,
        source: 'test',
        status: 'error',
        costUsd: 0,
      })),
    });
    await owner
      .put('/api/monitoring/alert-settings')
      .send({ emails: false })
      .expect(200);
    expect(
      (await owner.post('/api/monitoring/alerts/send').expect(201)).body
        .skipped,
    ).toBe('off');
  });

  it('a failed send is tried again later; no email server means a clear skip', async () => {
    await owner
      .put('/api/monitoring/alert-settings')
      .send({ emails: true })
      .expect(200);
    await owner
      .put('/api/cost/budget')
      .send({ monthlyBudgetUsd: 15 })
      .expect(200); // 80%+ used, new alert id
    sendMail().mockRejectedValueOnce(new Error('SMTP down'));
    await owner.post('/api/monitoring/alerts/send').expect(500);
    const retry = (await owner.post('/api/monitoring/alerts/send').expect(201))
      .body;
    expect(retry.sent.length).toBeGreaterThan(0);

    delete process.env.SMTP_URL;
    expect(
      (await owner.post('/api/monitoring/alerts/send').expect(201)).body
        .skipped,
    ).toBe('no-smtp');
    expect(
      (await owner.get('/api/monitoring/alert-settings').expect(200)).body
        .emailServerConfigured,
    ).toBe(false);
    process.env.SMTP_URL = 'smtp://localhost:2525';
  });
});
