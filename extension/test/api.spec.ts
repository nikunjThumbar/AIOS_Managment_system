import { describe, expect, it, vi } from 'vitest';
import { AiosError, createClient, normalizeBaseUrl } from '../src/api.js';

const settings = { baseUrl: 'https://aios.example.com', token: 'aios_secrettoken', notify: true };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('normalizeBaseUrl', () => {
  it.each([
    ['aios.company.com', 'https://aios.company.com', false],
    ['  https://aios.company.com/  ', 'https://aios.company.com', false],
    ['https://aios.company.com/some/path?x=1', 'https://aios.company.com', false],
    ['http://192.168.1.25:3000', 'http://192.168.1.25:3000', false],
    ['http://localhost:3000/', 'http://localhost:3000', false],
    ['http://aios-pc:3000', 'http://aios-pc:3000', false],
    ['http://aios.company.com', 'http://aios.company.com', true],
    // No scheme typed: local and office addresses get http, public names get https.
    ['localhost:3000', 'http://localhost:3000', false],
    ['192.168.1.25:3000', 'http://192.168.1.25:3000', false],
    ['10.0.0.5', 'http://10.0.0.5', false],
    ['aios-pc:3000', 'http://aios-pc:3000', false],
    ['172.20.1.1:3000', 'http://172.20.1.1:3000', false],
    ['aios.company.com:8443', 'https://aios.company.com:8443', false],
    ['203.0.113.7', 'https://203.0.113.7', false],
  ])('%s -> %s (insecure: %s)', (input, origin, insecure) => {
    expect(normalizeBaseUrl(input)).toEqual({ origin, insecure });
  });

  it.each(['', '   ', 'ftp://x.com', 'javascript:alert(1)', 'https://user:pw@x.com', 'https://'])('rejects %j', (input) => {
    expect(() => normalizeBaseUrl(input)).toThrow();
  });
});

describe('client', () => {
  it('sends the token only to the configured address, without cookies, and refuses redirects', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ user: { name: 'Maya' } }));
    await createClient(async () => settings, fetchFn).me();
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://aios.example.com/api/auth/me');
    expect(init.headers.Authorization).toBe('Bearer aios_secrettoken');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
  });

  it('posts JSON and passes the abort signal', async () => {
    const fetchFn = vi.fn().mockResolvedValue(json({ text: 'ok' }));
    const ctl = new AbortController();
    await createClient(async () => settings, fetchFn).run('agent1', { message: 'hi', conversationId: 'c1' }, ctl.signal);
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe('https://aios.example.com/api/agents/agent1/run');
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(init.body)).toEqual({ message: 'hi', conversationId: 'c1' });
    expect(init.signal).toBe(ctl.signal);
  });

  it('explains errors in plain words', async () => {
    const c = (res: Response | Error) => createClient(async () => settings, vi.fn()[res instanceof Error ? 'mockRejectedValue' : 'mockResolvedValue'](res));
    await expect(c(json({ message: 'x' }, 401)).me()).rejects.toMatchObject({ status: 401, authFailed: true, message: expect.stringMatching(/token was refused.*revoked or expired/) });
    await expect(c(json({ message: 'Agent is paused' }, 409)).run('a', { message: 'x' })).rejects.toMatchObject({ status: 409, message: 'Agent is paused' });
    await expect(c(json({ message: ['a', 'b'] }, 400)).me()).rejects.toMatchObject({ message: 'a, b' });
    await expect(c(json({ message: 'This token cannot do that. Use the AIOS web app.' }, 403)).me()).rejects.toThrow(/cannot do that/);
    await expect(c(new TypeError('Failed to fetch')).me()).rejects.toMatchObject({ status: 0, message: expect.stringMatching(/Cannot reach AIOS/) });
  });

  it('is not usable until connected', async () => {
    const fetchFn = vi.fn();
    await expect(createClient(async () => null, fetchFn).me()).rejects.toBeInstanceOf(AiosError);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('only lists agents that can take work', async () => {
    const agents = [
      { id: '1', status: 'ACTIVE' }, { id: '2', status: 'PAUSED' }, { id: '3', status: 'RETIRED' }, { id: '4', status: 'DRAFT' },
    ];
    const list = await createClient(async () => settings, vi.fn().mockResolvedValue(json(agents))).agents();
    expect(list.map((a) => a.id)).toEqual(['1', '4']);
  });
});
