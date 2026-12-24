import type { Agent, Approval, Conversation, ControlStatus, Me, RunResult, Task } from './types.js';
import type { Settings } from './storage.js';

export class AiosError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
  /** The token was refused: revoked, expired, or the password changed. */
  get authFailed() {
    return this.status === 401;
  }
}

/** This computer, a private network address, or a plain computer name: places where http is normal. */
const isLocalHost = (host: string) =>
  /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(host) || !host.includes('.');

/** Accepts what people type ("aios.company.com", "192.168.1.25:3000", "http://aios-pc:3000/") and returns the origin to call. */
export function normalizeBaseUrl(input: string): { origin: string; insecure: boolean } {
  let text = input.trim();
  if (!text) throw new Error('Enter the address of your AIOS');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // No scheme typed: office and home-lab addresses are normally plain http, public names https.
    let host = '';
    try {
      host = new URL(`https://${text}`).hostname;
    } catch {
      /* the real parse below reports it */
    }
    text = `${host && isLocalHost(host) ? 'http' : 'https'}://${text}`;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('That is not a valid web address');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The address must start with https:// or http://');
  if (url.username || url.password) throw new Error('Do not put a user name or password in the address');
  // Plain http is fine inside an office network or on this computer, but not over the internet.
  return { origin: url.origin, insecure: url.protocol === 'http:' && !isLocalHost(url.hostname) };
}

export type Client = ReturnType<typeof createClient>;

export function createClient(getSettings: () => Promise<Settings | null>, fetchFn: typeof fetch = fetch) {
  async function raw(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
    const s = await getSettings();
    if (!s) throw new AiosError(0, 'Not connected. Open the extension settings and add your AIOS address and token.');
    const { json, headers, ...rest } = init;
    return fetchFn(`${s.baseUrl}/api${path}`, {
      ...rest,
      // The token is sent only to the address the person chose. No cookies, and no following redirects to elsewhere.
      credentials: 'omit',
      redirect: 'error',
      headers: { Authorization: `Bearer ${s.token}`, ...(json !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      body: json !== undefined ? JSON.stringify(json) : rest.body,
    });
  }

  async function call<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
    let res: Response;
    try {
      res = await raw(path, init);
    } catch (e) {
      if (e instanceof AiosError) throw e;
      if ((e as Error).name === 'AbortError') throw e;
      throw new AiosError(0, 'Cannot reach AIOS. Check the address and your network connection.');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const message = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
      throw new AiosError(
        res.status,
        res.status === 401 ? 'Your token was refused. It may have been revoked or expired: create a new one in AIOS (Settings, Browser extension).' : message ?? res.statusText,
      );
    }
    return data as T;
  }

  return {
    me: () => call<Me>('/auth/me'),
    agents: async () => (await call<Agent[]>('/agents')).filter((a) => a.status === 'ACTIVE' || a.status === 'DRAFT'),
    run: (agentId: string, body: { message: string; conversationId?: string; attachmentIds?: string[] }, signal?: AbortSignal) =>
      call<RunResult>(`/agents/${agentId}/run`, { method: 'POST', json: body, signal }),
    conversation: (id: string) => call<Conversation>(`/conversations/${id}`),
    uploadImage: (fileName: string, dataUrl: string) => call<{ id: string }>('/attachments', { method: 'POST', json: { fileName, data: dataUrl } }),
    /** Images need the token too, so they are fetched here and shown from a local blob. */
    async imageBlob(id: string): Promise<Blob> {
      const res = await raw(`/attachments/${id}`);
      if (!res.ok) throw new AiosError(res.status, 'Image not available');
      return res.blob();
    },
    tasks: () => call<Task[]>('/tasks'),
    task: (id: string) => call<Task>(`/tasks/${id}`),
    createTask: (description: string) => call<Task>('/tasks', { method: 'POST', json: { description, mode: 'auto' } }),
    approvals: (status = 'PENDING') => call<Approval[]>(`/approvals?status=${status}`),
    approve: (id: string) => call<Approval>(`/approvals/${id}/approve`, { method: 'POST', json: {} }),
    reject: (id: string, note?: string) => call<Approval>(`/approvals/${id}/reject`, { method: 'POST', json: note ? { note } : {} }),
    control: () => call<ControlStatus>('/control/status'),
  };
}
