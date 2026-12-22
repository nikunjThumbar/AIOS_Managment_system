import 'dotenv/config';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import cookieParser from 'cookie-parser';
import { strToU8 } from 'fflate';
import { AppModule } from './../src/app.module.js';
import { base64, makeDocx, makePdf } from './helpers/files.js';

const stamp = Date.now();

describe('Phase 4: knowledge base and shared memory (e2e)', () => {
  let app: INestApplication;
  const client = () => request.agent(app.getHttpServer());
  let owner: ReturnType<typeof request.agent>;
  let modelId: string;
  let hr: { id: string };
  let finance: { id: string };
  let operator: ReturnType<typeof request.agent>;
  let viewer: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let reviewer: ReturnType<typeof request.agent>;

  const member = async (role: string) => {
    const email = `${role.toLowerCase()}-${stamp}@test.local`;
    await owner
      .post('/api/organization/members')
      .send({ email, name: role, password: 'member-pass-1', role })
      .expect(201);
    const c = client();
    await c
      .post('/api/auth/login')
      .send({ email, password: 'member-pass-1' })
      .expect(200);
    return c;
  };
  const upload = (
    c: ReturnType<typeof request.agent>,
    collection: string,
    fileName: string,
    bytes: Uint8Array,
    extra: object = {},
  ) =>
    c
      .post(`/api/knowledge/collections/${collection}/documents`)
      .send({ fileName, data: base64(bytes), ...extra });
  const addText = (collection: string, title: string, text: string) =>
    owner
      .post(`/api/knowledge/collections/${collection}/documents`)
      .send({ title, text })
      .expect(201);
  const newAgent = async (extra: Record<string, unknown>) =>
    (
      await owner
        .post('/api/agents')
        .send({
          name: `Agent ${Math.random().toString(36).slice(2, 7)}`,
          role: 'a test agent',
          instructions: 'Test.',
          aiModelId: modelId,
          ...extra,
        })
        .expect(201)
    ).body.id as string;
  const run = (agentId: string, message: string) =>
    owner.post(`/api/agents/${agentId}/run`).send({ message });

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
        email: `kn-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Knowledge',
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
    hr = (
      await owner
        .post('/api/knowledge/collections')
        .send({ name: 'HR policies', description: 'Leave, conduct, benefits' })
        .expect(201)
    ).body;
    finance = (
      await owner
        .post('/api/knowledge/collections')
        .send({ name: 'Finance', description: 'Budgets and approvals' })
        .expect(201)
    ).body;
    operator = await member('OPERATOR');
    viewer = await member('VIEWER');
    admin = await member('ADMIN');
    reviewer = await member('REVIEWER');
  }, 90_000);
  afterAll(() => app.close());

  it('manages collections, and only the right roles may change them', async () => {
    await owner
      .post('/api/knowledge/collections')
      .send({ name: 'HR policies' })
      .expect(409);
    await owner
      .post('/api/knowledge/collections')
      .send({ name: 'x' })
      .expect(400);

    expect(
      (await viewer.get('/api/knowledge/collections').expect(200)).body.map(
        (c: { name: string }) => c.name,
      ),
    ).toEqual(['Finance', 'HR policies']);
    await viewer
      .post('/api/knowledge/collections')
      .send({ name: 'Sneaky' })
      .expect(403);
    const temp = (
      await operator
        .post('/api/knowledge/collections')
        .send({ name: 'Temp' })
        .expect(201)
    ).body;
    await operator
      .patch(`/api/knowledge/collections/${temp.id}`)
      .send({ description: 'Renamed soon', name: 'Temp 2' })
      .expect(200);
    await owner
      .patch(`/api/knowledge/collections/${temp.id}`)
      .send({ name: 'HR policies' })
      .expect(409);
    await operator.delete(`/api/knowledge/collections/${temp.id}`).expect(403); // deleting needs an admin
    await admin.delete(`/api/knowledge/collections/${temp.id}`).expect(200);
    await owner
      .get(`/api/knowledge/collections/${temp.id}/documents`)
      .expect(404);
  });

  it('adds text, text files, Markdown, PDF and Word documents and shows how they were cut up', async () => {
    const pasted = (
      await addText(
        hr.id,
        'Remote work',
        'Employees may work remotely up to three days a week with their manager’s agreement.',
      )
    ).body;
    expect(pasted).toMatchObject({
      source: 'text',
      chunkCount: 1,
      title: 'Remote work',
    });

    const txt = (
      await upload(
        owner,
        hr.id,
        'leave-policy.txt',
        strToU8(
          'Annual leave\n\nEmployees receive 25 days of annual leave per year.\n\nLeave requests need manager approval.',
        ),
      ).expect(201)
    ).body;
    expect(txt).toMatchObject({
      title: 'Leave policy',
      source: 'file',
      fileName: 'leave-policy.txt',
      mediaType: 'text/plain',
    });

    await upload(
      owner,
      hr.id,
      'conduct.md',
      strToU8('# Code of conduct\n\nBe respectful. Report problems to HR.'),
    ).expect(201);
    const pdf = (
      await upload(
        owner,
        hr.id,
        'benefits.pdf',
        makePdf([
          'Health benefits',
          'The company pays 80 percent of health insurance.',
        ]),
      ).expect(201)
    ).body;
    expect(pdf.mediaType).toBe('application/pdf');
    const docx = (
      await upload(
        owner,
        hr.id,
        'handbook.docx',
        makeDocx([
          'Onboarding',
          'New staff receive a laptop on their first day.',
        ]),
      ).expect(201)
    ).body;
    expect(docx.title).toBe('Handbook');

    const list = (
      await owner
        .get(`/api/knowledge/collections/${hr.id}/documents`)
        .expect(200)
    ).body;
    expect(list).toHaveLength(5);
    const preview = (
      await owner.get(`/api/knowledge/documents/${txt.id}`).expect(200)
    ).body;
    expect(preview.chunks[0].text).toContain('25 days of annual leave');
    expect(preview.collection.name).toBe('HR policies');
    const stats = (
      await owner.get('/api/knowledge/collections').expect(200)
    ).body.find((c: { id: string }) => c.id === hr.id);
    expect(stats).toMatchObject({ documentCount: 5 });
    expect(stats.chunkCount).toBeGreaterThanOrEqual(5);
  });

  it('refuses bad uploads with reasons a person can act on', async () => {
    const reason = async (res: request.Test, expected: RegExp) =>
      expect((await res.expect(400)).body.message).toMatch(expected);
    await reason(
      upload(owner, hr.id, 'fake.pdf', strToU8('not a pdf')),
      /not a valid PDF/,
    );
    await reason(
      upload(owner, hr.id, 'tool.exe', new Uint8Array([0x4d, 0x5a, 0, 0])),
      /not supported/,
    );
    await reason(
      upload(owner, hr.id, 'old.doc', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])),
      /\.docx/,
    );
    await reason(
      upload(owner, hr.id, 'empty.txt', strToU8('   ')),
      /No readable text/,
    );
    await reason(upload(owner, hr.id, 'scan.pdf', makePdf([])), /scanned/);
    await reason(
      owner
        .post(`/api/knowledge/collections/${hr.id}/documents`)
        .send({ data: base64(strToU8('hello')) }),
      /file name/,
    );
    await reason(
      owner
        .post(`/api/knowledge/collections/${hr.id}/documents`)
        .send({ data: '***not base64***', fileName: 'a.txt' }),
      /not valid/,
    );
    await reason(
      owner
        .post(`/api/knowledge/collections/${hr.id}/documents`)
        .send({ text: 'some words here' }),
      /title/,
    );
    await reason(
      owner
        .post(`/api/knowledge/collections/${hr.id}/documents`)
        .send({ title: 'x', text: 'some text', url: 'https://example.com' }),
      /exactly one/,
    );
    await reason(
      owner
        .post(`/api/knowledge/collections/${hr.id}/documents`)
        .send({ title: 'x' }),
      /exactly one/,
    );
    // Web pages: private and local addresses are never fetched.
    await reason(
      owner
        .post(`/api/knowledge/collections/${hr.id}/documents`)
        .send({ url: 'http://127.0.0.1:4000/api/health' }),
      /Could not read that page/,
    );
    await owner
      .post(`/api/knowledge/collections/${hr.id}/documents`)
      .send({ url: 'not a url' })
      .expect(400);
    await owner
      .post('/api/knowledge/collections/nope/documents')
      .send({ title: 't', text: 'some text to add' })
      .expect(404);
  });

  it('finds the right passage, within the collections asked for, and sees changes at once', async () => {
    await addText(
      finance.id,
      'Expense approvals',
      'Expenses above 500 USD need manager approval. Travel must be booked through the finance team.',
    );
    const search = async (query: string, collectionIds?: string[]) =>
      (
        await owner
          .post('/api/knowledge/search')
          .send({ query, collectionIds })
          .expect(201)
      ).body as {
        documentTitle: string;
        collectionName: string;
        text: string;
      }[];

    expect(
      (await search('how many days of annual leave do I get'))[0],
    ).toMatchObject({
      documentTitle: 'Leave policy',
      collectionName: 'HR policies',
    });
    expect(
      (await search('what does the company pay for health insurance'))[0]
        .documentTitle,
    ).toBe('Benefits');
    expect((await search('laptop first day'))[0].documentTitle).toBe(
      'Handbook',
    );
    expect((await search('expense approval over 500'))[0].collectionName).toBe(
      'Finance',
    );
    expect(
      (await search('manager approval')).map((r) => r.collectionName),
    ).toEqual(expect.arrayContaining(['HR policies', 'Finance']));

    // Limited to one collection, nothing from the other comes back.
    const onlyHr = await search('manager approval', [hr.id]);
    expect(onlyHr.length).toBeGreaterThan(0);
    expect(onlyHr.every((r) => r.collectionName === 'HR policies')).toBe(true);
    expect(await search('quantum entanglement')).toEqual([]);
    await owner.post('/api/knowledge/search').send({ query: 'x' }).expect(400);

    // A new document is searchable immediately; a deleted one is gone immediately.
    const fresh = (
      await addText(
        hr.id,
        'Dress code',
        'On Fridays the dress code is casual, jeans are fine.',
      )
    ).body;
    expect((await search('casual jeans friday'))[0].documentTitle).toBe(
      'Dress code',
    );
    await owner.delete(`/api/knowledge/documents/${fresh.id}`).expect(200);
    expect(await search('casual jeans friday')).toEqual([]);
    await owner.get(`/api/knowledge/documents/${fresh.id}`).expect(404);
  });

  it('keeps each workspace to itself', async () => {
    const other = client();
    await other
      .post('/api/auth/register')
      .send({
        name: 'Other',
        email: `kn-other-${stamp}@test.local`,
        password: 'password123',
        organizationName: 'Other',
      })
      .expect(201);
    expect(
      (
        await other
          .post('/api/knowledge/search')
          .send({ query: 'annual leave' })
          .expect(201)
      ).body,
    ).toEqual([]);
    expect(
      (await other.get('/api/knowledge/collections').expect(200)).body,
    ).toEqual([]);
    const doc = (
      await owner
        .get(`/api/knowledge/collections/${hr.id}/documents`)
        .expect(200)
    ).body[0];
    await other.get(`/api/knowledge/documents/${doc.id}`).expect(404);
    await other.delete(`/api/knowledge/documents/${doc.id}`).expect(404);
    await other
      .post(`/api/knowledge/collections/${hr.id}/documents`)
      .send({ title: 't', text: 'planted text here' })
      .expect(404);
    await other.get('/api/memory').expect(200);
  });

  it('an agent can search only the collections it was given', async () => {
    const hrAgent = await newAgent({
      tools: ['search_knowledge'],
      knowledgeCollectionIds: [hr.id],
    });
    const found = await run(
      hrAgent,
      'mock:call search_knowledge {"query":"how many days of annual leave"}',
    ).expect(201);
    expect(found.body.text).toContain('25 days of annual leave');
    expect(found.body.text).toContain('Leave policy');
    expect(found.body.meta.steps[0]).toMatchObject({
      tool: 'search_knowledge',
      ok: true,
      detail: expect.stringContaining('Leave policy'),
    });

    // Finance content is out of reach for this agent, even when asked for by name.
    const blocked = await run(
      hrAgent,
      'mock:call search_knowledge {"query":"expense approval travel finance team"}',
    ).expect(201);
    expect(blocked.body.text).not.toContain('Travel must be booked');
    const byName = await run(
      hrAgent,
      'mock:call search_knowledge {"query":"expense approval","collection":"Finance"}',
    ).expect(201);
    expect(byName.body.text).toContain('No collection named');
    expect(byName.body.text).not.toContain('Travel must be booked');

    // Ticking the tool without giving any collection offers no tool at all; having a collection without the tool does too.
    const noCollections = await newAgent({ tools: ['search_knowledge'] });
    expect(
      (
        await run(
          noCollections,
          'mock:call search_knowledge {"query":"annual leave"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/not available/);
    const noTool = await newAgent({
      tools: [],
      knowledgeCollectionIds: [hr.id],
    });
    expect(
      (
        await run(
          noTool,
          'mock:call search_knowledge {"query":"annual leave"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/not available/);

    // The choice is part of the agent's version and shows in its settings.
    const agent = (await owner.get(`/api/agents/${hrAgent}`).expect(200)).body;
    expect(agent.versions[0].knowledgeCollectionIds).toEqual([hr.id]);
    // After the collection is deleted the agent simply finds nothing.
    const doomed = (
      await owner
        .post('/api/knowledge/collections')
        .send({ name: 'Doomed' })
        .expect(201)
    ).body;
    await addText(
      doomed.id,
      'Secret plan',
      'The secret plan is to paint the office green.',
    );
    const painter = await newAgent({
      tools: ['search_knowledge'],
      knowledgeCollectionIds: [doomed.id],
    });
    expect(
      (
        await run(
          painter,
          'mock:call search_knowledge {"query":"paint the office"}',
        ).expect(201)
      ).body.text,
    ).toContain('paint the office green');
    await owner.delete(`/api/knowledge/collections/${doomed.id}`).expect(200);
    expect(
      (
        await run(
          painter,
          'mock:call search_knowledge {"query":"paint the office"}',
        ).expect(201)
      ).body.text,
    ).toMatch(/not available/);
  });

  it('people manage shared memory; roles limit who may add, confirm and delete', async () => {
    const note = (
      await operator
        .post('/api/memory')
        .send({ content: 'Our fiscal year starts on 1 April.', kind: 'fact' })
        .expect(201)
    ).body;
    expect(note).toMatchObject({
      scope: 'company',
      verified: true,
      source: 'person',
    });
    await viewer
      .post('/api/memory')
      .send({ content: 'Viewers cannot add notes.' })
      .expect(403);
    await reviewer
      .post('/api/memory')
      .send({ content: 'Reviewers cannot add notes either.' })
      .expect(403);
    expect((await viewer.get('/api/memory').expect(200)).body).toHaveLength(1);

    await viewer
      .patch(`/api/memory/${note.id}`)
      .send({ content: 'Defaced' })
      .expect(403);
    await reviewer
      .patch(`/api/memory/${note.id}`)
      .send({
        content: 'Our fiscal year starts on 1 April (decided 2026).',
        kind: 'decision',
      })
      .expect(200);
    await viewer.delete(`/api/memory/${note.id}`).expect(403);
    const found = (await owner.get('/api/memory?q=fiscal%20year').expect(200))
      .body;
    expect(found[0]).toMatchObject({
      kind: 'decision',
      content: expect.stringContaining('decided 2026'),
      updatedById: expect.any(String),
    });
    expect(
      (await owner.get('/api/memory?q=unrelated%20gibberish').expect(200)).body,
    ).toEqual([]);

    // Validation.
    await operator
      .post('/api/memory')
      .send({ content: 'x'.repeat(1300) })
      .expect(400);
    expect(
      (
        await operator
          .post('/api/memory')
          .send({ content: 'x'.repeat(700) })
          .expect(400)
      ).body.message,
    ).toMatch(/at most 600/);
    await operator
      .post('/api/memory')
      .send({ content: 'Short', kind: 'rumour' })
      .expect(400);
    await operator
      .post('/api/memory')
      .send({ content: 'For one agent only', scope: 'agent' })
      .expect(400);
    await operator
      .post('/api/memory')
      .send({
        content: 'For a stranger agent',
        scope: 'agent',
        agentId: 'nope',
      })
      .expect(400);

    await reviewer.delete(`/api/memory/${note.id}`).expect(200);
    await owner.delete(`/api/memory/${note.id}`).expect(404);
    const log = (
      await owner.get('/api/audit-logs?take=200').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(log).toEqual(
      expect.arrayContaining([
        'knowledge.collection_created',
        'knowledge.document_added',
        'knowledge.document_deleted',
        'memory.created',
        'memory.updated',
        'memory.deleted',
      ]),
    );
  });

  it('agents save and recall notes; what an agent saves stays unverified and private to it until a person confirms it', async () => {
    const a = await newAgent({ tools: ['remember', 'recall_memory'] });
    const b = await newAgent({ tools: ['recall_memory'] });

    const saved = await run(
      a,
      'mock:call remember {"content":"Customer Acme prefers invoices in euros.","kind":"preference","scope":"company"}',
    ).expect(201);
    expect(saved.body.text).toContain('"saved":true');
    expect(saved.body.meta.steps[0]).toMatchObject({
      tool: 'remember',
      ok: true,
      detail: expect.stringContaining('waiting for a person'),
    });
    const again = await run(
      a,
      'mock:call remember {"content":"  customer ACME prefers invoices in euros. ","kind":"preference","scope":"company"}',
    ).expect(201);
    expect(again.body.text).toContain('"alreadyKnown":true');
    await run(
      a,
      'mock:call remember {"content":"I like to answer politely.","scope":"agent"}',
    ).expect(201);

    // The author sees both, marked unverified. Another agent sees neither.
    const mine = (
      await run(a, 'mock:call recall_memory {"query":"invoices euros"}').expect(
        201,
      )
    ).body.text;
    expect(mine).toContain('Acme prefers invoices in euros');
    expect(mine).toContain('unverified');
    expect(
      (
        await run(
          b,
          'mock:call recall_memory {"query":"invoices euros"}',
        ).expect(201)
      ).body.text,
    ).toContain('Nothing is remembered');

    // In the memory browser it is flagged, with who saved it.
    const items = (await owner.get('/api/memory?verified=false').expect(200))
      .body;
    expect(items).toHaveLength(2);
    const shared = items.find((i: { scope: string }) => i.scope === 'company');
    expect(shared).toMatchObject({
      source: 'agent',
      verified: false,
      kind: 'preference',
      createdByAgentId: a,
    });
    expect(
      items.find((i: { scope: string }) => i.scope === 'agent'),
    ).toMatchObject({ agentId: a, agentName: expect.any(String) });

    // A person confirms it: now other agents can recall it too. The private note stays private.
    await owner
      .patch(`/api/memory/${shared.id}`)
      .send({ verified: true })
      .expect(200);
    const nowShared = (
      await run(b, 'mock:call recall_memory {"query":"invoices euros"}').expect(
        201,
      )
    ).body.text;
    expect(nowShared).toContain('Acme prefers invoices in euros');
    expect(nowShared).toContain('"verified":true');
    expect(
      (await run(b, 'mock:call recall_memory {}').expect(201)).body.text,
    ).not.toContain('answer politely');

    // The tool must be ticked: an agent without remember cannot save.
    expect(
      (
        await run(
          b,
          'mock:call remember {"content":"I should not be able to save this."}',
        ).expect(201)
      ).body.text,
    ).toMatch(/not available/);
    // Bad input is reported to the agent, not crashed on.
    expect(
      (await run(a, 'mock:call remember {"content":"x".repeat(5)}').expect(201))
        .body.text,
    ).toBeDefined();
    const audit = (
      await owner.get('/api/audit-logs?take=200').expect(200)
    ).body.map((e: { action: string }) => e.action);
    expect(audit).toContain('memory.saved_by_agent');
    expect(audit).toContain('memory.verified');
  });
});
