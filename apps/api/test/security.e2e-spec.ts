import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { AppModule } from './../src/app.module.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();

describe('Office security: registration, lockout, passwords, member removal (e2e)', () => {
  let app: INestApplication;
  const client = () => request.agent(app.getHttpServer());
  const login = async (email: string, password: string) => {
    const c = client();
    const res = await c.post('/api/auth/login').send({ email, password });
    return { c, res };
  };
  const register = (name: string, email: string) =>
    client()
      .post('/api/auth/register')
      .send({
        name,
        email,
        password: 'password123',
        organizationName: `${name} Org`,
      });

  let owner: ReturnType<typeof request.agent>;
  const ownerEmail = `sec-owner-${stamp}@test.local`;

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
    owner = client();
    await owner
      .post('/api/auth/register')
      .send({
        name: 'Owner',
        email: ownerEmail,
        password: 'password123',
        organizationName: 'Sec',
      })
      .expect(201);
  });
  afterAll(async () => {
    process.env.ALLOW_REGISTRATION = 'true';
    await app.close();
  });

  it('registration is closed once the workspace exists, unless switched on', async () => {
    process.env.ALLOW_REGISTRATION = 'false';
    expect((await client().get('/api/auth/status').expect(200)).body).toEqual({
      registrationOpen: false,
    });
    const closed = await register(
      'Stranger',
      `stranger-${stamp}@test.local`,
    ).expect(403);
    expect(closed.body.message).toMatch(/Registration is closed/);

    process.env.ALLOW_REGISTRATION = 'true';
    expect((await client().get('/api/auth/status').expect(200)).body).toEqual({
      registrationOpen: true,
    });
    await register('Welcome', `welcome-${stamp}@test.local`).expect(201);
  });

  it('locks an account after repeated wrong passwords and records it for administrators', async () => {
    const email = `lock-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({
        email,
        name: 'Lock Me',
        password: 'right-password',
        role: 'OPERATOR',
      })
      .expect(201);
    expect((await login(email, 'right-password')).res.status).toBe(200);

    for (let i = 1; i <= 8; i++) {
      const { res } = await login(email, `wrong-${i}`);
      expect(res.status).toBe(401);
      expect(res.body.message).toBe('Invalid email or password');
    }
    const locked = await login(email, 'right-password'); // the right password no longer helps while locked
    expect(locked.res.status).toBe(429);
    expect(locked.res.body.message).toMatch(
      /Too many failed attempts\. Try again in 15 minutes/,
    );

    // An unknown address is limited the same way, so the lockout does not reveal which accounts exist.
    const ghost = `ghost-${stamp}@test.local`;
    for (let i = 0; i < 8; i++)
      expect((await login(ghost, 'x')).res.status).toBe(401);
    expect((await login(ghost, 'x')).res.status).toBe(429);

    const audit = (
      await owner.get('/api/audit-logs?take=200').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(audit).toContain('auth.login_failed');
    expect(audit).toContain('auth.login_locked');

    // An administrator's password reset unlocks the person.
    const members = (await owner.get('/api/organization/members').expect(200))
      .body;
    const m = members.find(
      (x: { user: { email: string } }) => x.user.email === email,
    );
    await owner
      .post(`/api/organization/members/${m.id}/reset-password`)
      .send({ password: 'fresh-password-1' })
      .expect(201);
    expect((await login(email, 'fresh-password-1')).res.status).toBe(200);
  }, 40_000);

  it('changing your password signs out your other sessions and keeps this one', async () => {
    const email = `pw-${stamp}@test.local`;
    const first = await register('Pw User', email).expect(201);
    expect(first.status).toBe(201);
    const laptop = await login(email, 'password123');
    const phone = await login(email, 'password123');
    expect(laptop.res.status).toBe(200);
    await laptop.c.get('/api/auth/me').expect(200);
    await sleep(1_200); // sessions are timestamped to the second

    await laptop.c
      .post('/api/auth/change-password')
      .send({ currentPassword: 'nope-nope', newPassword: 'brand-new-pass' })
      .expect(400);
    await laptop.c
      .post('/api/auth/change-password')
      .send({ currentPassword: 'password123', newPassword: 'password123' })
      .expect(400);
    await laptop.c
      .post('/api/auth/change-password')
      .send({ currentPassword: 'password123', newPassword: 'short' })
      .expect(400);
    await laptop.c
      .post('/api/auth/change-password')
      .send({ currentPassword: 'password123', newPassword: 'brand-new-pass' })
      .expect(200);

    const mine = (await laptop.c.get('/api/audit-logs').expect(200)).body.map((e: { action: string }) => e.action);
    expect(mine).toContain('auth.password_changed');
    await laptop.c.get('/api/auth/me').expect(200); // the device that changed it stays signed in
    await phone.c.get('/api/auth/me').expect(401); // every other device is signed out
    expect((await login(email, 'password123')).res.status).toBe(401);
    expect((await login(email, 'brand-new-pass')).res.status).toBe(200);
  }, 20_000);

  it('administrators can reset a password and remove access, within safe limits', async () => {
    const email = `staff-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({
        email,
        name: 'Staff',
        password: 'staff-password-1',
        role: 'OPERATOR',
      })
      .expect(201);
    const adminEmail = `admin-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({
        email: adminEmail,
        name: 'Admin',
        password: 'admin-password-1',
        role: 'ADMIN',
      })
      .expect(201);
    const staff = await login(email, 'staff-password-1');
    const admin = await login(adminEmail, 'admin-password-1');
    await sleep(1_200);

    const members = async () =>
      (await owner.get('/api/organization/members').expect(200)).body as {
        id: string;
        role: string;
        user: { email: string; id: string };
      }[];
    const find = async (e: string) =>
      (await members()).find((m) => m.user.email === e)!;

    // Reset: the person's old sessions and password stop working.
    await owner
      .post(
        `/api/organization/members/${(await find(email)).id}/reset-password`,
      )
      .send({ password: 'reset-password-2' })
      .expect(201);
    await staff.c.get('/api/auth/me').expect(401);
    expect((await login(email, 'staff-password-1')).res.status).toBe(401);
    expect((await login(email, 'reset-password-2')).res.status).toBe(200);

    // Limits: not your own, not too short, not an owner's unless you are an owner.
    await owner
      .post(
        `/api/organization/members/${(await find(ownerEmail)).id}/reset-password`,
      )
      .send({ password: 'whatever-123' })
      .expect(400);
    await owner
      .post(
        `/api/organization/members/${(await find(email)).id}/reset-password`,
      )
      .send({ password: 'short' })
      .expect(400);
    await admin.c
      .post(
        `/api/organization/members/${(await find(ownerEmail)).id}/reset-password`,
      )
      .send({ password: 'takeover-123' })
      .expect(400);
    await admin.c
      .delete(`/api/organization/members/${(await find(ownerEmail)).id}`)
      .expect(400); // an admin cannot remove an owner
    await owner
      .delete(`/api/organization/members/${(await find(ownerEmail)).id}`)
      .expect(400); // nobody removes themselves

    // A person who is in two organizations cannot have their password reset by one of them.
    const sharedEmail = `shared-${stamp}@test.local`;
    await register('Shared', sharedEmail).expect(201); // has their own organization
    await owner
      .post('/api/organization/members')
      .send({ email: sharedEmail, role: 'VIEWER' })
      .expect(201);
    const shared = await find(sharedEmail);
    const refused = await owner
      .post(`/api/organization/members/${shared.id}/reset-password`)
      .send({ password: 'takeover-123' })
      .expect(403);
    expect(refused.body.message).toMatch(/only they can change their password/);
    expect((await login(sharedEmail, 'password123')).res.status).toBe(200); // still theirs

    // Removing: access ends immediately.
    const again = await login(email, 'reset-password-2');
    await owner
      .delete(`/api/organization/members/${(await find(email)).id}`)
      .expect(200);
    await again.c.get('/api/auth/me').expect(401);
    expect((await login(email, 'reset-password-2')).res.status).toBe(401);
    expect((await members()).some((m) => m.user.email === email)).toBe(false);

    const audit = (
      await owner.get('/api/audit-logs?take=200').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(audit).toEqual(
      expect.arrayContaining([
        'org.member.password_reset',
        'org.member.removed',
      ]),
    );
  }, 30_000);
});
