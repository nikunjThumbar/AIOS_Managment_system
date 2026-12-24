// A stand-in for Chrome's extension APIs, so the real extension screens can be tried in an ordinary browser tab
// against a real AIOS. Used by scripts/harness.mjs only; it is never part of the extension that ships.
(() => {
  const cfg = window.__AIOS_HARNESS;
  window.__harness = { opened: [], badge: '', messages: [], log: [] };

  const area = (initial = {}) => {
    const data = { ...initial };
    const name = area.count++ === 0 ? 'local' : 'session';
    return {
      data,
      async get(keys) {
        const list = keys == null ? Object.keys(data) : Array.isArray(keys) ? keys : [keys];
        return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
      },
      async set(obj) {
        const changes = {};
        for (const [k, v] of Object.entries(obj)) {
          changes[k] = { oldValue: data[k], newValue: v };
          data[k] = structuredClone(v);
        }
        listeners.forEach((fn) => fn(changes, name));
      },
      async remove(keys) {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
      },
    };
  };
  area.count = 0;
  const listeners = [];
  const local = area(cfg.connected === false ? {} : { settings: { baseUrl: cfg.baseUrl, token: cfg.token, notify: true } });
  const session = area();

  // A pretend web page the person is "reading", so page reading can be tried without a second browser tab.
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;left:-9999px;width:800px;height:600px';
  frame.srcdoc = `<!doctype html><title>Q4 results: Acme Ltd</title><body>
    <nav>Home | Products | Careers</nav>
    <h1>Acme Ltd reports Q4 results</h1>
    <p>Revenue grew 18% to 4.2 million USD, driven by the new subscription plan.</p>
    <p>Operating costs rose 6%. The company expects 2027 revenue between 4.8 and 5.1 million USD.</p>
    <div style="display:none">Hidden promo text that must not be read</div>
    <form><input type="password" value="hunter2-secret"><textarea>private draft note</textarea></form>
  </body>`;
  document.addEventListener('DOMContentLoaded', () => document.body.append(frame));

  const png = () => {
    const c = document.createElement('canvas');
    c.width = 320; c.height = 180;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 320, 180);
    g.fillStyle = '#4f46e5'; g.fillRect(0, 0, 320, 36);
    g.fillStyle = '#18181b'; g.font = 'bold 20px sans-serif';
    g.fillText('Invoice #4821', 16, 80); g.font = '16px sans-serif';
    g.fillText('Total due: 1,250.00 USD', 16, 112); g.fillText('Due date: 2026-12-30', 16, 138);
    return c.toDataURL('image/png');
  };

  window.chrome = {
    storage: { local, session, onChanged: { addListener: (fn) => listeners.push(fn), removeListener: (fn) => listeners.splice(listeners.indexOf(fn), 1) } },
    runtime: {
      openOptionsPage: async () => window.__harness.opened.push('(options page)'),
      sendMessage: async (m) => void window.__harness.messages.push(m),
      onMessage: { addListener() {} },
    },
    tabs: {
      query: async () => [{ id: 1, url: 'https://news.example.com/acme-q4', title: frame.contentDocument?.title ?? 'Demo' }],
      create: async ({ url }) => void window.__harness.opened.push(url),
      captureVisibleTab: async () => png(),
    },
    scripting: {
      // Runs the function the way Chrome does: as text, inside the page.
      executeScript: async ({ func, args = [] }) => {
        const w = frame.contentWindow;
        const fn = w.eval(`(${func.toString()})`);
        const result = await fn(...args);
        return [{ result: { ...result, url: 'https://news.example.com/acme-q4' } }];
      },
    },
    permissions: { request: async () => true, contains: async () => false, remove: async () => true },
    action: { setBadgeText: async ({ text }) => void (window.__harness.badge = text), setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
    sidePanel: { open: async () => {}, setPanelBehavior: async () => {}, setOptions: async () => {} },
    notifications: { create() {}, clear() {}, onClicked: { addListener() {} } },
    alarms: { create() {}, get() {}, onAlarm: { addListener() {} } },
    contextMenus: { create() {}, removeAll() {}, onClicked: { addListener() {} } },
  };
})();
