import { AiosError, createClient, normalizeBaseUrl } from './api.js';
import { clearSettings, getSettings, saveSettings } from './storage.js';
import { h } from './dom.js';

const app = document.getElementById('app')!;
const note = h('div', { class: 'hidden', role: 'status' });

function show(kind: 'ok' | 'error' | 'warn' | 'hint', text: string) {
  note.className = `notice ${kind === 'hint' ? '' : kind}`;
  note.textContent = text;
}

async function render() {
  const settings = await getSettings();
  const address = h('input', { class: 'input', id: 'address', type: 'text', placeholder: 'https://aios.yourcompany.com', value: settings?.baseUrl ?? '', autocomplete: 'off' });
  const token = h('input', { class: 'input', id: 'token', type: 'password', placeholder: settings ? 'Saved. Paste a new token to replace it' : 'aios_…', autocomplete: 'off', spellcheck: 'false' });
  const notify = h('input', { type: 'checkbox', id: 'notify', checked: settings?.notify ?? true });
  const connect = h('button', { class: 'btn', type: 'submit' }, settings ? 'Save and test' : 'Connect');

  const form = h(
    'form',
    {
      class: 'stack',
      onSubmit: async (e: Event) => {
        e.preventDefault();
        connect.disabled = true;
        try {
          const { origin, insecure } = normalizeBaseUrl(address.value);
          const tokenValue = token.value.trim() || settings?.token || '';
          if (!/^aios_[A-Za-z0-9_-]{20,}$/.test(tokenValue)) throw new Error('Paste the token you created in AIOS (it starts with aios_).');
          // Chrome asks the person to allow this one address. The extension cannot reach any other site.
          const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
          if (!granted) throw new Error('Chrome needs your permission to connect to that address. Press Connect again and allow it.');
          const candidate = { baseUrl: origin, token: tokenValue, notify: notify.checked };
          const me = await createClient(async () => candidate).me();
          await saveSettings(candidate);
          void chrome.runtime.sendMessage({ type: 'poll-now' });
          show('ok', `Connected as ${me.user.name} (${me.role.toLowerCase()}) in ${me.organization.name}.${insecure ? ' Note: this address is not encrypted (http). It is fine inside your office network, but use https over the internet.' : ''}`);
          token.value = '';
          token.placeholder = 'Saved. Paste a new token to replace it';
          connect.textContent = 'Save and test';
          disconnect.classList.remove('hidden');
        } catch (err) {
          show('error', err instanceof AiosError || err instanceof Error ? err.message : 'Something went wrong');
        } finally {
          connect.disabled = false;
        }
      },
    },
    h('div', {}, h('label', { for: 'address' }, 'Your AIOS address'), address, h('div', { class: 'muted small' }, 'The web address your team uses to open AIOS.')),
    h('div', {}, h('label', { for: 'token' }, 'Your personal token'), token, h('div', { class: 'muted small' }, 'Create it in AIOS: Settings → Browser extension → Create token.')),
    h('label', { class: 'row', for: 'notify', style: 'font-weight:500' }, notify, 'Notify me when an agent needs my approval'),
    h('div', { class: 'row' }, connect),
  );

  const disconnect = h(
    'button',
    {
      class: `btn danger small ${settings ? '' : 'hidden'}`,
      type: 'button',
      onClick: async () => {
        if (!confirm('Disconnect this browser from AIOS? The token is removed from this browser (revoke it in AIOS Settings too if it is lost).')) return;
        await clearSettings();
        show('hint', 'Disconnected.');
        await render();
      },
    },
    'Disconnect this browser',
  );

  app.replaceChildren(
    h('h1', {}, h('img', { class: 'logo', src: 'icons/icon48.png', alt: '' }), 'AIOS Assistant'),
    h('p', { class: 'muted' }, 'Use your company’s AI agents from any web page.'),
    h('div', { class: 'card' }, h('h2', {}, 'Connect to AIOS'), form, h('div', { style: 'margin-top:10px' }, note), h('div', { style: 'margin-top:10px' }, disconnect)),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'How to get your token'),
      h('ol', { class: 'steps' }, h('li', {}, 'Open AIOS in your browser and sign in.'), h('li', {}, 'Go to Settings, then Browser extension, and press Create token.'), h('li', {}, 'Copy the token (it is shown once) and paste it above.')),
      h('p', { class: 'muted small' }, 'A token can use agents, give tasks and decide approvals. It cannot manage people or settings. You can revoke it any time in AIOS.'),
    ),
    h(
      'div',
      { class: 'card' },
      h('h2', {}, 'Using it'),
      h('ul', {}, h('li', {}, 'Click the toolbar icon (or press Ctrl+Shift+Y) to open the side panel.'), h('li', {}, 'Right-click selected text or a page and choose “Ask AIOS…”.'), h('li', {}, 'The red number on the icon is how many actions wait for your approval.')),
      h('p', { class: 'muted small' }, 'The extension reads a page only when you ask it to, and only the text you can see. It never reads form fields or passwords.'),
    ),
  );
}

void render();
