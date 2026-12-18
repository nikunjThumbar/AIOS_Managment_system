import { keywordRoute, parseDecision, type RoutableAgent } from './task-router.js';

const agents: RoutableAgent[] = [
  { id: 'php', name: 'PHP & Laravel Developer', role: 'a PHP developer', description: null },
  { id: 'node', name: 'Node.js Backend Developer', role: 'a Node developer', description: null },
  { id: 'shop', name: 'Shopify Developer', role: 'a Shopify developer', description: null },
  { id: 'full', name: 'Full-Stack Developer', role: 'a full-stack developer', description: null },
  { id: 'res', name: 'Researcher', role: 'a research specialist', description: null },
  { id: 'mob', name: 'Mobile App Developer', role: 'a mobile developer', description: null },
  { id: 'py', name: 'Python & AI Developer', role: 'a Python developer', description: null },
  { id: 'img', name: 'Image Studio', role: 'an image analyst', description: null },
];

describe('task router', () => {
  it.each([
    ['Fix the Laravel login redirect loop', 'php'],
    ['Add a metafield to the Shopify product page Liquid template', 'shop'],
    ['Create an Express endpoint that streams CSV', 'node'],
    ['What are the latest trends in AI agents?', 'res'],
    ['Something vague with no keywords', 'full'],
    ['Build a React Native screen with Expo camera', 'mob'],
    ['Write a FastAPI endpoint that summarises PDFs with an LLM', 'py'],
    ['Design a logo for our bakery and describe the image', 'img'],
  ])('keyword rules send "%s" to %s', (task, id) => {
    expect(keywordRoute(task, agents).agentId).toBe(id);
  });

  it('flags outages as critical work for a strong model', () => {
    const d = keywordRoute('Production is down: checkout page returns 500 on our Shopify store', agents);
    expect(d).toMatchObject({ agentId: 'shop', priority: 'critical', tier: 'strong' });
  });

  it('treats a short question as simple work for a fast model', () => {
    expect(keywordRoute('How do I read a PHP array key safely?', agents)).toMatchObject({ complexity: 'simple', tier: 'fast' });
  });

  it('accepts a model answer wrapped in text and matches the agent by name', () => {
    const raw = 'Sure!\n{"agent":"shopify developer","title":"Fix cart","priority":"high","complexity":"moderate","tier":"balanced","reason":"Shopify work."}';
    expect(parseDecision(raw, agents)).toMatchObject({ agentId: 'shop', priority: 'high', tier: 'balanced' });
  });

  it('rejects answers with unknown agents or invalid fields', () => {
    expect(parseDecision('{"agent":"Chef","title":"x y","priority":"high","complexity":"simple","tier":"fast","reason":"r"}', agents)).toBeNull();
    expect(parseDecision('{"agent":"Researcher","title":"x y","priority":"urgent","complexity":"simple","tier":"fast","reason":"r"}', agents)).toBeNull();
    expect(parseDecision('no json here', agents)).toBeNull();
  });

  it('keeps a team plan only when at least two steps match real agents', () => {
    const base = '"title":"Shop feature","priority":"medium","complexity":"complex","tier":"strong","reason":"r"';
    const team = parseDecision(`{"agent":"Shopify Developer",${base},"plan":[{"agent":"PHP & Laravel Developer","goal":"Build the API"},{"agent":"Shopify Developer","goal":"Build the theme part"},{"agent":"Ghost","goal":"Unknown agent step"}]}`, agents);
    expect(team?.plan).toEqual([
      { agentId: 'php', agentName: 'PHP & Laravel Developer', goal: 'Build the API' },
      { agentId: 'shop', agentName: 'Shopify Developer', goal: 'Build the theme part' },
    ]);
    const solo = parseDecision(`{"agent":"Shopify Developer",${base},"plan":[{"agent":"Shopify Developer","goal":"Do it all"}]}`, agents);
    expect(solo?.plan).toBeUndefined();
  });
});
