import { AiosError, createClient } from './api.js';
import { buildMessage, buildTaskDescription, hostOf, looksLikePageQuestion, MAX_CONTEXTS, MAX_QUESTION_CHARS, parseMessage, type PageContext } from './context.js';
import { clear, h, sendIcon, timeAgo } from './dom.js';
import { extractPage, type PageText } from './inject.js';
import { MAX_CONTEXT_CHARS } from './context.js';
import { renderMarkdown } from './markdown.js';
import { getSettings, getUi, patchUi, takePending, type Settings } from './storage.js';
import type { Agent, Approval, CallMeta, ChatMessage, Me, Source, Task } from './types.js';

const client = createClient(getSettings);
const app = document.getElementById('app')!;

type Tab = 'chat' | 'tasks' | 'approvals';
let settings: Settings;
let me: Me;
let agents: Agent[] = [];
let tab: Tab = 'chat';
let pendingCount = 0;
/** Timers owned by the visible tab; cleared whenever the tab changes. */
let timers: number[] = [];
let cleanups: (() => void)[] = [];

const canRun = () => ['OPERATOR', 'ADMIN', 'OWNER'].includes(me.role);
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const notice = (kind: 'error' | 'ok' | 'warn' | '', text: string) => h('div', { class: `notice ${kind}`, role: kind === 'error' ? 'alert' : 'status' }, text);

/* ------------------------------------------------------------------ start */

async function start() {
  const s = await getSettings();
  if (!s) {
    app.replaceChildren(
      h('div', { class: 'empty' },
        h('h2', {}, 'Connect AIOS'),
        h('p', {}, 'Add your AIOS address and personal token to start.'),
        h('button', { class: 'btn', onClick: () => void chrome.runtime.openOptionsPage() }, 'Open settings')),
    );
    return;
  }
  settings = s;
  try {
    [me, agents] = await Promise.all([client.me(), client.agents()]);
  } catch (e) {
    app.replaceChildren(
      h('div', { class: 'empty stack' },
        notice('error', errorText(e)),
        h('div', { class: 'row', style: 'justify-content:center' },
          h('button', { class: 'btn', onClick: () => void start() }, 'Try again'),
          h('button', { class: 'btn ghost', onClick: () => void chrome.runtime.openOptionsPage() }, 'Settings'))),
    );
    return;
  }
  tab = (await getUi()).tab ?? 'chat';
  renderShell();
  void refreshPendingCount();
}

async function refreshPendingCount() {
  try {
    pendingCount = (await client.approvals('PENDING')).length;
  } catch {
    return;
  }
  const badge = document.getElementById('approvals-count');
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.classList.toggle('hidden', pendingCount === 0);
  }
}

/* ------------------------------------------------------------------ shell */

function renderShell() {
  const view = h('main', { class: 'view', id: 'view' });
  const tabs = h('nav', { class: 'tabs', role: 'tablist' },
    ...(['chat', 'tasks', 'approvals'] as Tab[]).map((t) =>
      h('button', {
        role: 'tab', 'aria-selected': String(t === tab), 'data-tab': t,
        onClick: () => switchTab(t),
      }, t === 'chat' ? 'Chat' : t === 'tasks' ? 'Tasks' : 'Approvals', t === 'approvals' && h('span', { class: `count ${pendingCount ? '' : 'hidden'}`, id: 'approvals-count' }, String(pendingCount)))));

  app.replaceChildren(
    h('header', { class: 'top' },
      h('span', { class: 'dot', title: 'Connected' }),
      h('span', { class: 'title', title: `${me.user.name} · ${me.organization.name}` }, me.organization.name),
      h('span', { class: 'badge' }, me.role.toLowerCase()),
      h('button', { class: 'btn ghost small', title: 'Open AIOS in a tab', onClick: () => void chrome.tabs.create({ url: `${settings.baseUrl}/dashboard` }) }, 'Open AIOS ↗'),
      h('button', { class: 'btn ghost small', title: 'Settings', 'aria-label': 'Settings', onClick: () => void chrome.runtime.openOptionsPage() }, '⚙')),
    tabs,
    view,
  );
  renderTab();
}

function switchTab(t: Tab) {
  tab = t;
  void patchUi({ tab: t });
  for (const b of document.querySelectorAll<HTMLElement>('nav.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === t));
  renderTab();
}

function renderTab() {
  for (const id of timers) clearInterval(id);
  for (const undo of cleanups) undo();
  timers = [];
  cleanups = [];
  const view = document.getElementById('view')!;
  clear(view);
  if (tab === 'chat') void chatView(view);
  else if (tab === 'tasks') void tasksView(view);
  else void approvalsView(view);
}

/* ------------------------------------------------------------------ images */

/** Images need the token, so they are fetched here and shown from a local blob. */
function imageEl(id: string, cls = 'thumb'): HTMLImageElement {
  const img = h('img', { class: cls, alt: 'Image', loading: 'lazy' });
  client.imageBlob(id).then((b) => (img.src = URL.createObjectURL(b))).catch(() => img.replaceWith(h('span', { class: 'muted small' }, '[image unavailable]')));
  img.addEventListener('click', () => img.src && void chrome.tabs.create({ url: img.src }));
  return img;
}

/**
 * Reads the tab the person is looking at (scrolling through it first), or just their selection.
 * Shared by the chat and the tasks. Throws a message that is fit to show them.
 */
async function readTab(kind: 'page' | 'selection'): Promise<{ context: PageContext; truncated: boolean }> {
  try {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!active?.id) throw new Error('No page is open.');
    const [res] = await chrome.scripting.executeScript({ target: { tabId: active.id }, func: extractPage, args: [MAX_CONTEXT_CHARS, kind === 'page'] });
    const page = res?.result as PageText | undefined;
    if (!page) throw new Error('Could not read the page.');
    const text = kind === 'selection' ? page.selection : page.text;
    if (!text.trim()) throw new Error(kind === 'selection' ? 'Select some text on the page first.' : 'There is no readable text on this page.');
    return { context: { kind, title: page.title, url: page.url, text }, truncated: page.truncated };
  } catch (e) {
    const msg = errorText(e);
    // Chrome only lets the extension read a page after you invoke it on that page.
    throw new Error(
      /Cannot access|permission|activeTab|extensions gallery|chrome:/i.test(msg)
        ? 'Chrome has not allowed AIOS to read this page yet. Click the AIOS icon (or press Ctrl+Shift+Y) while on that page, or right-click it and choose “Ask AIOS about this page”.'
        : msg,
    );
  }
}

/* ------------------------------------------------------------------ chat */

async function chatView(view: HTMLElement) {
  const ui = await getUi();
  const usable = agents;
  if (!usable.length) {
    view.append(h('div', { class: 'empty' }, 'No agents are available yet. Ask an admin to activate one in AIOS.'));
    return;
  }
  let agentId = usable.find((a) => a.id === ui.agentId)?.id ?? usable[0].id;
  let conversationId: string | undefined = ui.conversations?.[agentId];
  let contexts: PageContext[] = [];
  let screenshot: string | null = null;
  let busy = false;
  let abort: AbortController | null = null;

  const list = h('div', { class: 'scroll', id: 'messages', 'aria-live': 'polite' });
  const chips = h('div', { class: 'chips' });
  const quick = h('div', { class: 'quick' });
  const status = h('div', { class: 'small muted', style: 'min-height:16px' });
  const input = h('textarea', { maxlength: MAX_QUESTION_CHARS, placeholder: canRun() ? 'Ask your agent… (Enter to send, Shift+Enter for a new line)' : 'Your role cannot run agents', 'aria-label': 'Message', disabled: !canRun() });
  const send = h('button', { class: 'btn icon', type: 'button', title: 'Send (Enter)', 'aria-label': 'Send message' }, sendIcon());
  const picker = h('select', { 'aria-label': 'Agent' }, ...usable.map((a) => h('option', { value: a.id, ...(a.id === agentId && { selected: true }) }, `${a.name}${a.status === 'DRAFT' ? ' (draft)' : ''}`)));

  const hint = () => usable.find((a) => a.id === agentId)?.role ?? '';

  function emptyState() {
    clear(list);
    list.append(h('div', { class: 'empty' },
      h('div', {}, `Chatting with `, h('b', {}, usable.find((a) => a.id === agentId)!.name)),
      h('div', { class: 'small' }, hint()),
      h('p', { class: 'small' }, 'Use “＋ Page” or “＋ Selection” to share what you are reading, or “＋ Screenshot” to show it. You can also right-click a page and choose “Ask AIOS”.')));
  }

  function renderChips() {
    clear(chips);
    contexts.forEach((c, i) =>
      chips.append(h('span', { class: 'chip', title: `${c.url}\n${c.text.length} characters` },
        h('span', {}, `${c.kind === 'selection' ? '✂' : '📄'} ${c.title || hostOf(c.url)}`),
        h('button', { 'aria-label': 'Remove', onClick: () => ((contexts = contexts.filter((_, j) => j !== i)), renderChips()) }, '×'))));
    if (screenshot) chips.append(h('span', { class: 'chip' }, h('span', {}, '🖼 Screenshot'), h('button', { 'aria-label': 'Remove screenshot', onClick: () => ((screenshot = null), renderChips()) }, '×')));
    clear(quick);
    if (contexts.length || screenshot)
      for (const q of contexts.length ? ['Summarize this', 'Key points and numbers', 'Explain it simply', 'Draft a reply'] : ['Describe this screenshot', 'What looks wrong here?', 'Extract the text'])
        quick.append(h('button', { type: 'button', onClick: () => ((input.value = q), input.focus()) }, q));
  }

  function userBubble(content: string, imageIds: string[] = []) {
    const parsed = parseMessage(content);
    const bubble = h('div', { class: 'msg user' }, h('div', { class: 'who' }, 'You'));
    if (parsed.contexts.length || imageIds.length)
      bubble.append(h('div', { class: 'chips' },
        ...parsed.contexts.map((c) => h('span', { class: 'chip', title: c.url }, h('span', {}, `${c.selected ? '✂' : '📄'} ${c.title || hostOf(c.url)}`))),
        ...(imageIds.length ? [h('span', { class: 'chip' }, h('span', {}, `🖼 ${imageIds.length} image${imageIds.length > 1 ? 's' : ''}`))] : [])));
    bubble.append(h('div', { class: 'bubble' }, parsed.question));
    return bubble;
  }

  function assistantBubble(text: string, meta?: CallMeta | null, imageIds: string[] = [], name?: string) {
    const el = h('div', { class: 'msg assistant' }, h('div', { class: 'who' }, name ?? usable.find((a) => a.id === agentId)?.name ?? 'Agent'));
    const body = h('div', { class: 'bubble', html: renderMarkdown(text) });
    for (const id of imageIds) body.append(imageEl(id));
    el.append(body);
    const sources: Source[] = meta?.sources ?? [];
    if (sources.length)
      el.append(h('details', { class: 'sources' }, h('summary', {}, `${sources.length} source${sources.length > 1 ? 's' : ''}`),
        h('ol', {}, ...sources.map((s) => h('li', {}, h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title || hostOf(s.url)))))));
    const steps = meta?.steps ?? [];
    if (steps.length) el.append(h('div', { class: 'meta' }, `Tools used: ${[...new Set(steps.map((s) => s.tool.replace(/_/g, ' ')))].join(', ')}${steps.some((s) => !s.ok) ? ' (some failed)' : ''}`));
    if (meta) el.append(h('div', { class: 'meta' }, `${meta.model} · ${(meta.latencyMs / 1000).toFixed(1)}s · ${meta.inputTokens + meta.outputTokens} tokens`));
    return el;
  }

  async function loadConversation() {
    clear(list);
    if (!conversationId) return emptyState();
    list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), 'Loading chat…'));
    try {
      const convo = await client.conversation(conversationId);
      clear(list);
      for (const m of convo.messages as ChatMessage[]) list.append(m.role === 'user' ? userBubble(m.content, m.attachments ?? []) : assistantBubble(m.content, m.meta, m.attachments ?? m.meta?.images ?? []));
      if (!convo.messages.length) emptyState();
      list.scrollTop = list.scrollHeight;
    } catch {
      conversationId = undefined; // deleted or not mine: start fresh
      emptyState();
    }
  }

  /** Adds the current tab's text (scrolling through the page first) or just the selected text. Returns false if it could not. */
  async function addPage(kind: 'page' | 'selection'): Promise<boolean> {
    status.textContent = kind === 'page' ? 'Reading and scrolling the page…' : '';
    try {
      const { context, truncated } = await readTab(kind);
      const others = contexts.filter((c) => !(c.kind === kind && c.url === context.url));
      if (others.length >= MAX_CONTEXTS) throw new Error(`You can share up to ${MAX_CONTEXTS} pages or selections at once. Remove one with × first.`);
      contexts = [...others, context];
      renderChips();
      status.textContent = kind === 'page' && truncated ? 'The page is long: the first part was added.' : '';
      input.focus();
      return true;
    } catch (e) {
      status.textContent = errorText(e);
      return false;
    }
  }

  async function addScreenshot() {
    status.textContent = '';
    try {
      screenshot = await chrome.tabs.captureVisibleTab({ format: 'png' });
      renderChips();
    } catch {
      status.textContent = 'Chrome has not allowed AIOS to capture this tab yet. Click the AIOS icon (or press Ctrl+Shift+Y) while on that page, then try again.';
    }
  }

  async function submit() {
    if (busy || !canRun()) return;
    const question = input.value.trim();
    if (!question && !contexts.length && !screenshot) return;
    busy = true;
    send.disabled = true;
    // "Summarize this article" / "check the current tab": read the tab for them, so the ＋ Page button is not needed.
    if (!contexts.length && !screenshot && settings.autoRead !== false && looksLikePageQuestion(question)) {
      const read = await addPage('page');
      if (!read) {
        busy = false;
        send.disabled = false; // the reason is shown under the message box; the message is kept
        return;
      }
    }
    abort = new AbortController();
    const message = buildMessage(question || (screenshot ? 'Look at this screenshot.' : 'Summarize this.'), contexts);
    const shotNow = screenshot;
    if (!list.querySelector('.msg')) clear(list);
    list.append(userBubble(message, shotNow ? ['pending'] : []));
    const started = Date.now();
    const working = h('div', { class: 'msg assistant' }, h('div', { class: 'bubble muted' }, h('span', { class: 'spinner' }), h('span', { id: 'elapsed' }, 'Working…'), ' ', h('button', { class: 'btn ghost small', onClick: () => abort?.abort() }, 'Stop waiting')));
    list.append(working);
    list.scrollTop = list.scrollHeight;
    const tick = setInterval(() => { const e = working.querySelector('#elapsed'); if (e) e.textContent = `Working… ${Math.round((Date.now() - started) / 1000)}s`; }, 1000);
    input.value = '';
    contexts = [];
    screenshot = null;
    renderChips();
    status.textContent = '';
    try {
      const attachmentIds = shotNow ? [(await client.uploadImage(`screenshot-${Date.now()}.png`, shotNow)).id] : undefined;
      const r = await client.run(agentId, { message, conversationId, attachmentIds }, abort.signal);
      conversationId = r.conversationId;
      await patchUi({ conversations: { ...((await getUi()).conversations ?? {}), [agentId]: conversationId } });
      working.replaceWith(assistantBubble(r.text, r.meta, r.images, r.agentName));
      void refreshPendingCount(); // an agent may have asked for approval
      void chrome.runtime.sendMessage({ type: 'poll-now' });
    } catch (e) {
      const stopped = (e as Error).name === 'AbortError';
      working.replaceWith(h('div', { class: 'msg' }, notice(stopped ? 'warn' : 'error', stopped ? 'Stopped waiting. The agent may still finish; find the chat in AIOS.' : errorText(e))));
      input.value = question; // keep what they typed
    } finally {
      clearInterval(tick);
      busy = false;
      send.disabled = false;
      list.scrollTop = list.scrollHeight;
    }
  }

  picker.addEventListener('change', async () => {
    agentId = picker.value;
    await patchUi({ agentId });
    conversationId = (await getUi()).conversations?.[agentId];
    await loadConversation();
  });
  send.addEventListener('click', () => void submit());
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submit();
    }
  });

  view.append(
    h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, picker),
      h('button', { class: 'btn ghost small', title: 'Start a new chat', onClick: async () => {
        conversationId = undefined;
        await patchUi({ conversations: { ...((await getUi()).conversations ?? {}), [agentId]: undefined as unknown as string } });
        emptyState();
      } }, 'New chat'),
      h('button', { class: 'btn ghost small', title: 'Open this chat in AIOS', onClick: () => void chrome.tabs.create({ url: `${settings.baseUrl}/agents/${agentId}${conversationId ? `?c=${conversationId}` : ''}` }) }, '↗')),
    list,
    h('div', { class: 'composer' },
      !canRun() && notice('warn', `Your role (${me.role.toLowerCase()}) cannot run agents. Ask an admin for the operator role.`),
      chips, quick, input,
      h('div', { class: 'row', style: 'margin-top:6px' },
        h('button', { class: 'btn ghost small', type: 'button', onClick: () => void addPage('page') }, '＋ Page'),
        h('button', { class: 'btn ghost small', type: 'button', onClick: () => void addPage('selection') }, '＋ Selection'),
        h('button', { class: 'btn ghost small', type: 'button', onClick: () => void addScreenshot() }, '＋ Screenshot'),
        h('span', { class: 'grow' }), send),
      status),
  );
  renderChips();
  await loadConversation();

  // Text sent from the right-click menu arrives here.
  const usePending = async () => {
    const p = await takePending();
    if (!p) return;
    contexts = [...contexts, p.context];
    renderChips();
    if (!input.value) input.value = p.context.kind === 'selection' ? 'Explain this' : 'Summarize this page';
    input.focus();
    input.select();
  };
  void usePending();
  const onChange = (changes: Record<string, unknown>, area: string) => {
    if (area === 'session' && 'pending' in changes) void usePending();
  };
  chrome.storage.onChanged.addListener(onChange);
  cleanups.push(() => chrome.storage.onChanged.removeListener(onChange));
}

/* ------------------------------------------------------------------ tasks */

async function tasksView(view: HTMLElement) {
  const list = h('div', { class: 'stack' });
  const text = h('textarea', { placeholder: 'Describe the work. AIOS picks the right agent or team. (Enter to send, Shift+Enter for a new line)', 'aria-label': 'Task', disabled: !canRun() });
  const status = h('div', { class: 'small' });
  const send = h('button', { class: 'btn icon', title: 'Send task (Enter)', 'aria-label': 'Send task', disabled: !canRun() }, sendIcon());
  const open = new Set<string>();
  /** True while any task is still working, so the list keeps refreshing by itself. */
  let running = false;

  const chip = (t: Task) => h('span', { class: `badge ${t.status === 'DONE' ? 'ok' : t.status === 'FAILED' ? 'bad' : 'warn'}` }, t.status === 'ROUTING' ? 'routing' : t.status.toLowerCase());

  async function load() {
    try {
      const tasks = (await client.tasks()).slice(0, 15);
      clear(list);
      if (!tasks.length) list.append(h('div', { class: 'empty' }, 'No tasks yet.'));
      for (const t of tasks) {
        const d = h('details', { class: 'card item', ...(open.has(t.id) && { open: true }) },
          h('summary', {}, chip(t), h('span', { class: 'grow' }, t.title), h('span', { class: 'muted small' }, timeAgo(t.createdAt))),
          h('div', { class: 'body' },
            h('div', { class: 'small muted' }, `${t.agent?.name ?? 'Choosing an agent…'}${t.answeredBy ? ` · ${t.answeredBy}` : ''} · ${t.priority}`),
            t.error && notice('error', t.error),
            t.result ? h('div', { class: 'bubble', html: renderMarkdown(t.result) }) : t.status === 'DONE' ? null : h('div', { class: 'muted small' }, h('span', { class: 'spinner' }), 'Working…'),
            h('button', { class: 'btn ghost small', onClick: () => void chrome.tabs.create({ url: `${settings.baseUrl}/tasks` }) }, 'Open in AIOS ↗')));
        d.addEventListener('toggle', () => (d.open ? open.add(t.id) : open.delete(t.id)));
        list.append(d);
      }
      running = tasks.some((t) => t.status === 'ROUTING' || t.status === 'RUNNING');
    } catch (e) {
      clear(list);
      list.append(notice('error', errorText(e)));
      running = false;
    }
  }

  send.addEventListener('click', async () => {
    const question = text.value.trim();
    if (question.length < 5) return void (status.textContent = 'Write at least a few words.');
    send.disabled = true;
    status.textContent = '';
    try {
      let description = question;
      // "Summarize this article": the agent works on the server and cannot see your browser, so the tab is read here and sent along.
      if (settings.autoRead !== false && looksLikePageQuestion(question)) {
        status.textContent = 'Reading and scrolling the current tab…';
        const { context } = await readTab('page');
        description = buildTaskDescription(question, [context]);
        status.textContent = `Sending the task with “${context.title || hostOf(context.url)}”…`;
      }
      const t = await client.createTask(description);
      status.textContent = '';
      text.value = '';
      open.add(t.id);
      await load();
    } catch (e) {
      status.replaceChildren(notice('error', errorText(e)));
    } finally {
      send.disabled = !canRun();
    }
  });

  // Enter sends, Shift+Enter makes a new line (also not while an input method is composing).
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!send.disabled) send.click();
    }
  });

  view.append(h('div', { class: 'scroll stack' },
    h('div', { class: 'card stack' }, text, h('div', { class: 'row' }, h('span', { class: 'small muted grow' }, 'Tasks run in the background. Say “this tab” or “this article” and the page you are on is included.'), send), status),
    list));
  await load();
  // Refresh while something is working (and the panel is visible); stay quiet otherwise.
  timers.push(window.setInterval(() => void (running && !document.hidden && load()), 3000));
}

/* ------------------------------------------------------------------ approvals */

function detailRows(a: Approval): HTMLElement[] {
  const rows: HTMLElement[] = [];
  const kv = (k: string, v: unknown) => rows.push(h('div', { class: 'kv' }, h('b', {}, k), h('div', {}, String(v).slice(0, 1500))));
  for (const [k, v] of Object.entries(a.input)) if (v !== undefined && v !== '') kv(k, typeof v === 'string' ? v : JSON.stringify(v));
  return rows;
}

async function approvalsView(view: HTMLElement) {
  const list = h('div', { class: 'stack' });
  const mayDecide = canRun();

  function card(a: Approval) {
    const result = h('div', {});
    const approve = h('button', { class: 'btn ok small' }, 'Approve');
    const reject = h('button', { class: 'btn danger small' }, 'Reject');
    // Two clicks to approve: what happens next (an email, a data change) cannot be undone.
    let armed = false;
    approve.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        approve.textContent = 'Confirm approve';
        setTimeout(() => ((armed = false), (approve.textContent = 'Approve')), 8000);
        return;
      }
      approve.disabled = reject.disabled = true;
      try {
        const r = await client.approve(a.id);
        result.replaceChildren(notice(r.status === 'DONE' ? 'ok' : 'error', r.status === 'DONE' ? 'Approved and done.' : `Approved, but it failed: ${r.error ?? 'unknown error'}`));
        approve.remove();
        reject.remove();
        void refreshPendingCount();
        void chrome.runtime.sendMessage({ type: 'poll-now' });
      } catch (e) {
        result.replaceChildren(notice('error', errorText(e)));
        approve.disabled = reject.disabled = false;
      }
    });
    reject.addEventListener('click', async () => {
      approve.disabled = reject.disabled = true;
      try {
        await client.reject(a.id);
        result.replaceChildren(notice('', 'Rejected. Nothing was done.'));
        approve.remove();
        reject.remove();
        void refreshPendingCount();
        void chrome.runtime.sendMessage({ type: 'poll-now' });
      } catch (e) {
        result.replaceChildren(notice('error', errorText(e)));
        approve.disabled = reject.disabled = false;
      }
    });
    return h('div', { class: 'card stack' },
      h('div', { class: 'row wrap' }, h('span', { class: `badge ${a.risk === 'high' ? 'bad' : 'warn'}` }, `${a.risk} risk`), h('b', {}, a.summary)),
      h('div', { class: 'small muted' }, `Asked by ${a.agentName} · ${timeAgo(a.createdAt)} · ${a.tool.replace(/_/g, ' ')}`),
      ...detailRows(a),
      result,
      mayDecide
        ? h('div', { class: 'row' }, approve, reject, h('span', { class: 'grow' }), h('button', { class: 'btn ghost small', title: 'Edit the request before approving', onClick: () => void chrome.tabs.create({ url: `${settings.baseUrl}/control` }) }, 'Edit in AIOS ↗'))
        : h('div', { class: 'small muted' }, 'Your role cannot decide approvals.'));
  }

  /** Which items are on screen. The list is only redrawn when this changes, so a click is never lost to a refresh. */
  let shown = '';

  async function load() {
    try {
      const pending = await client.approvals('PENDING');
      pendingCount = pending.length;
      const badge = document.getElementById('approvals-count');
      if (badge) (badge.textContent = String(pending.length)), badge.classList.toggle('hidden', !pending.length);
      const ids = pending.map((a) => a.id).join(',');
      if (ids === shown) return;
      shown = ids;
      clear(list);
      if (!pending.length) list.append(h('div', { class: 'empty' }, h('div', {}, '✓ Nothing is waiting for approval.'), h('p', { class: 'small' }, 'When an agent wants to send an email or change data, it appears here.')));
      for (const a of pending) list.append(card(a));
    } catch (e) {
      shown = '';
      clear(list);
      list.append(notice('error', errorText(e)));
    }
  }

  view.append(h('div', { class: 'scroll' }, list));
  await load();
  timers.push(window.setInterval(() => !document.hidden && void load(), 10_000));
}

/* ------------------------------------------------------------------ react to settings changes */

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'settings' in changes) void start();
});

void start();
