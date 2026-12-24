import type { PageContext } from './context.js';

export interface Settings {
  /** Origin of the AIOS web app, e.g. https://aios.company.com or http://192.168.1.25:3000 */
  baseUrl: string;
  /** Personal access token (created in AIOS under Settings > Browser extension). */
  token: string;
  /** Show a desktop notification when an agent asks for approval. */
  notify: boolean;
  /** Read the current tab by itself when a message is about it (default on). */
  autoRead?: boolean;
}

export async function getSettings(): Promise<Settings | null> {
  const { settings } = (await chrome.storage.local.get('settings')) as { settings?: Settings };
  return settings?.baseUrl && settings?.token ? settings : null;
}

export const saveSettings = (s: Settings) => chrome.storage.local.set({ settings: s });

export async function clearSettings() {
  await chrome.storage.local.remove(['settings', 'seenApprovals', 'ui']);
  await chrome.action.setBadgeText({ text: '' });
}

export interface UiState {
  agentId?: string;
  /** The open chat for each agent, so the panel resumes where it was. */
  conversations?: Record<string, string>;
  tab?: 'chat' | 'tasks' | 'approvals';
}

export async function getUi(): Promise<UiState> {
  return (((await chrome.storage.local.get('ui')) as { ui?: UiState }).ui) ?? {};
}

export async function patchUi(patch: Partial<UiState>) {
  await chrome.storage.local.set({ ui: { ...(await getUi()), ...patch } });
}

/** Page text handed from a right-click menu to the side panel. Kept in memory only (session storage). */
export interface Pending {
  context: PageContext;
  at: number;
}

export const setPending = (p: Pending) => chrome.storage.session.set({ pending: p });

export async function takePending(): Promise<Pending | null> {
  const { pending } = (await chrome.storage.session.get('pending')) as { pending?: Pending };
  if (!pending) return null;
  await chrome.storage.session.remove('pending');
  return Date.now() - pending.at < 5 * 60_000 ? pending : null;
}
