// Pretends to be an AIOS server for manual UI tests (harness --mock): no login or real model needed.
// Records every request body in window.__harness.posts so a test can check exactly what the screens sent.
(() => {
  const real = window.fetch.bind(window);
  const h = (window.__harness = window.__harness || {});
  h.posts = [];
  const tasks = [];
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (url, init = {}) => {
    const u = String(url);
    const m = /\/api(\/[^?]*)(\?.*)?$/.exec(u);
    if (!m) return real(url, init);
    const path = m[1];
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body ? JSON.parse(init.body) : null;
    if (method !== 'GET') h.posts.push({ path, body });
    await new Promise((r) => setTimeout(r, 150));
    if (path === '/auth/me') return json({ user: { id: 'u1', name: 'Demo Owner', email: 'demo@aios.test' }, organization: { id: 'o1', name: 'Demo Org' }, role: 'OWNER' });
    if (path === '/agents') return json([{ id: 'a1', name: 'Technical Writer', role: 'a technical writer', description: null, status: 'ACTIVE' }]);
    if (path === '/approvals') return json([]);
    if (path === '/tasks' && method === 'GET') return json(tasks);
    if (path === '/tasks' && method === 'POST') {
      const t = { id: 't' + (tasks.length + 1), title: body.description.slice(0, 40), status: 'DONE', priority: 'low', agent: { id: 'a1', name: 'Technical Writer' }, answeredBy: 'mock', result: 'Task done: ' + body.description, error: null, conversationId: null, createdAt: new Date().toISOString() };
      tasks.unshift(t);
      return json(t, 201);
    }
    if (/^\/agents\/[^/]+\/run$/.test(path)) {
      const text = body.message.includes('[Web page context')
        ? '**Summary of the page you were reading**\n\n- Revenue grew 18% to 4.2 million USD\n- 2027 guidance: 4.8 to 5.1 million USD'
        : 'A plain answer: no page was attached.';
      return json({ text, conversationId: 'c1', images: [], agentName: 'Technical Writer', meta: { model: 'mock', inputTokens: 10, outputTokens: 20, latencyMs: 900, costUsd: 0 } }, 201);
    }
    if (/^\/conversations\//.test(path)) return json({ id: 'c1', title: 'x', agentId: 'a1', messages: [] });
    return json({ message: 'not mocked: ' + path }, 404);
  };
})();
