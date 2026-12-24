import { AiosError, createClient } from './api.js';
import { extractPage } from './inject.js';
import { MAX_CONTEXT_CHARS } from './context.js';
import { getSettings, setPending } from './storage.js';

const client = createClient(getSettings);

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'aios-selection', title: 'Ask AIOS about “%s”', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'aios-page', title: 'Ask AIOS about this page', contexts: ['page'] });
  });
}

function scheduleBadgeCheck() {
  chrome.alarms.get('poll', (a) => {
    if (!a) chrome.alarms.create('poll', { periodInMinutes: 1, delayInMinutes: 0.1 });
  });
}

/** One panel for the whole window: it stays open when you switch tabs (a tab-specific panel would not). */
function setupPanel() {
  void chrome.sidePanel.setOptions({ path: 'sidepanel.html', enabled: true });
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
}

chrome.runtime.onInstalled.addListener((details) => {
  setupMenus();
  scheduleBadgeCheck();
  setupPanel();
  if (details.reason === 'install') void chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(() => {
  scheduleBadgeCheck();
  setupPanel();
});

/** Right-click: open the panel at once (while the click still counts), then hand it the page text. */
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const tabId = tab.id;
  void chrome.sidePanel.open({ windowId: tab.windowId });
  void (async () => {
    const kind = info.menuItemId === 'aios-selection' ? 'selection' : 'page';
    let title = tab.title ?? '';
    let url = tab.url ?? '';
    let text = info.selectionText ?? '';
    if (kind === 'page') {
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: extractPage, args: [MAX_CONTEXT_CHARS, true] });
        const page = res?.result;
        if (page) ({ title, url } = page), (text = page.selection || page.text);
      } catch {
        text = ''; // Chrome does not let extensions read this page (for example chrome:// pages)
      }
    }
    if (text.trim()) await setPending({ context: { kind: info.menuItemId === 'aios-selection' ? 'selection' : 'page', title, url, text }, at: Date.now() });
  })();
});

/** The toolbar badge shows how many agent actions wait for approval. */
async function setBadge(text: string, color = '#dc2626', title = 'AIOS Assistant') {
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title });
}

async function poll() {
  const settings = await getSettings();
  if (!settings) return void (await chrome.action.setBadgeText({ text: '' }));
  try {
    const pending = await client.approvals('PENDING');
    await setBadge(pending.length ? String(Math.min(pending.length, 99)) : '', '#dc2626', pending.length ? `AIOS: ${pending.length} waiting for approval` : 'AIOS Assistant');

    const stored = (await chrome.storage.local.get('seenApprovals')) as { seenApprovals?: string[] };
    const seen = new Set(stored.seenApprovals ?? []);
    // The first check after connecting only records what is already waiting, so nobody gets a burst of old alerts.
    if (stored.seenApprovals && settings.notify) {
      const fresh = pending.filter((a) => !seen.has(a.id));
      for (const a of fresh.slice(0, 3))
        chrome.notifications.create(`approval-${a.id}`, {
          type: 'basic', iconUrl: 'icons/icon128.png', title: 'AIOS: approval needed',
          message: `${a.agentName}: ${a.summary}`.slice(0, 200), priority: 1,
        });
      if (fresh.length > 3)
        chrome.notifications.create('approval-more', { type: 'basic', iconUrl: 'icons/icon128.png', title: 'AIOS: approvals waiting', message: `${fresh.length - 3} more actions need your approval.`, priority: 1 });
    }
    await chrome.storage.local.set({ seenApprovals: pending.map((a) => a.id) });
  } catch (e) {
    if (e instanceof AiosError && e.authFailed) await setBadge('!', '#d97706', 'AIOS: your token was refused. Open settings to reconnect.');
    // Network errors are normal when the laptop sleeps or leaves the office; keep the last badge and try again.
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'poll') void poll();
});
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'poll-now') void poll();
});
chrome.notifications.onClicked.addListener(async (id) => {
  const settings = await getSettings();
  if (settings) void chrome.tabs.create({ url: `${settings.baseUrl}/control` });
  chrome.notifications.clear(id);
});
