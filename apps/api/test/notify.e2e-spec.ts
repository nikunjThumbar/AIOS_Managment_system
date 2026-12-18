import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import nodemailer from 'nodemailer';
import { AppModule } from './../src/app.module.js';

// No real mail leaves this test: the transport is replaced by a recorder.
vi.mock('nodemailer', () => {
  const sendMail = vi.fn().mockResolvedValue({ messageId: 'test-message-id' });
  return { default: { createTransport: vi.fn(() => ({ sendMail })) } };
});

describe('Approval emails (e2e, mail transport faked)', () => {
  let app: INestApplication;
  let owner: ReturnType<typeof request.agent>;
  let ownerEmail: string;
  let agentId: string;
  const sendMail = () =>
    (
      nodemailer.createTransport('x') as unknown as {
        sendMail: ReturnType<typeof vi.fn>;
      }
    ).sendMail;

  beforeAll(async () => {
    process.env.SMTP_URL = 'smtp://localhost:2525';
    process.env.SMTP_FROM = 'AIOS <aios@test.local>';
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
    ownerEmail = `notify-${Date.now()}@test.local`;
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: ownerEmail,
        password: 'password123',
        organizationName: 'Notify',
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
          name: 'Mailer',
          role: 'test',
          instructions: 'x',
          aiModelId: modelId,
          tools: ['send_email'],
        })
        .expect(201)
    ).body.id;
  });
  afterAll(async () => {
    delete process.env.SMTP_URL;
    await app.close();
  });

  it('tells the organization admins when something waits, and sends the approved (edited) email for real', async () => {
    await owner
      .post(`/api/agents/${agentId}/run`)
      .send({
        message:
          'mock:call send_email {"to":"client@example.com","subject":"Quarterly numbers","body":"Draft body"}',
      })
      .expect(201);

    // 1) The admin is notified, with a link to decide.
    await vi.waitFor(() => expect(sendMail()).toHaveBeenCalledTimes(1));
    const note = sendMail().mock.calls[0][0];
    expect(note.to).toBe(ownerEmail);
    expect(note.subject).toMatch(
      /^AIOS: approval needed\. Send email to client@example.com/,
    );
    expect(note.text).toContain('Mailer is waiting for a decision');
    expect(note.text).toContain('/control');
    expect(note.text).not.toContain('Draft body'); // the notification does not carry the email's content

    // 2) Approving with an edit sends exactly the edited email.
    const pending = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body[0];
    const done = await owner
      .post(`/api/approvals/${pending.id}/approve`)
      .send({
        input: {
          to: 'client@example.com',
          subject: 'Quarterly numbers (final)',
          body: 'Final body',
        },
      })
      .expect(201);
    expect(done.body).toMatchObject({
      status: 'DONE',
      result: {
        sent: true,
        to: 'client@example.com',
        messageId: 'test-message-id',
      },
    });
    expect(sendMail()).toHaveBeenCalledTimes(2);
    expect(sendMail().mock.calls[1][0]).toMatchObject({
      from: 'AIOS <aios@test.local>',
      to: 'client@example.com',
      subject: 'Quarterly numbers (final)',
      text: 'Final body',
    });
  });

  it('a rejected request sends nothing to the client', async () => {
    sendMail().mockClear();
    await owner
      .post(`/api/agents/${agentId}/run`)
      .send({
        message:
          'mock:call send_email {"to":"client@example.com","subject":"Oops","body":"Do not send"}',
      })
      .expect(201);
    await vi.waitFor(() => expect(sendMail()).toHaveBeenCalledTimes(1)); // only the notification to the admin
    const pending = (
      await owner.get('/api/approvals?status=PENDING').expect(200)
    ).body[0];
    await owner
      .post(`/api/approvals/${pending.id}/reject`)
      .send({})
      .expect(201);
    expect(sendMail()).toHaveBeenCalledTimes(1);
    expect(
      sendMail().mock.calls.some(
        (call: { to: string }[]) => call[0].to === 'client@example.com',
      ),
    ).toBe(false);
  });
});
