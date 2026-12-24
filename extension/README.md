# AIOS Assistant: the Chrome extension

Use your company's AIOS agents from any web page.

- **Chat** with any agent in Chrome's side panel. The panel stays open as you switch tabs. Just say what you want: *"check this tab and summarize the article"* and the extension reads the current tab for you (scrolling through it so the whole article loads), then answers in the chat. You can also share the page, the selected text or a screenshot with one click.
- **Right-click** selected text or a page and choose *Ask AIOS…*.
- **Tasks**: describe the work; AIOS picks the right agent or team and shows the result. Say "this tab" or "this article" (for example *"summarize blog article"*) and the page you are on is read and sent with the task, because the agents work on the server and cannot see your browser.
- **Approvals**: a red number on the toolbar icon shows how many agent actions (emails, data changes) wait for you. Review them and approve or reject from the panel; you get a desktop notification when a new one arrives.

It needs Chrome 116 or newer (or Edge, Brave and other Chromium browsers).

## Install (for colleagues)

1. Download `releases/aios-extension-v0.1.3.zip` and unzip it to a folder you will keep (for example `C:\AIOS-extension`). Chrome reads the extension from that folder, so do not delete it.
2. In Chrome open `chrome://extensions`, switch on **Developer mode** (top right), press **Load unpacked** and choose the unzipped folder.
3. Pin the extension (puzzle icon, then the pin) so the **A** icon is always visible.
4. The settings page opens by itself. In **AIOS → Settings → Browser extension** create a token, copy it, and paste it with your AIOS address into the extension.

To update: unzip the new version over the same folder and press the reload arrow on the extension's card in `chrome://extensions`.

## Using it

| You want to | Do this |
|---|---|
| Open the panel | Click the **A** icon, or press **Ctrl+Shift+Y** (Cmd+Shift+Y on Mac) |
| Ask about the page you are reading | Type e.g. *"summarize this article"* or *"check the current tab and list the key points"* and press **Enter**. The tab is read automatically |
| Add a page without asking yet | **＋ Page** (up to 4 pages or selections at once, then ask "compare these") |
| Send a message | **Enter** (Shift+Enter for a new line), or the paper-plane button |
| Ask about a few sentences | Select them, then **＋ Selection**, or right-click → **Ask AIOS about "…"** |
| Show a screenshot to Image Studio | Choose *Image Studio*, press **＋ Screenshot** |
| Approve an agent's email | **Approvals** tab → **Approve** → **Confirm approve** (two clicks on purpose) |

If the extension says Chrome has not allowed it to read a page yet, click the **A** icon (or press Ctrl+Shift+Y) while on that page, or use the right-click menu. Chrome only lets an extension read a page after you invoke it there.

To skip that click on every new tab, open the extension's settings and switch on **Let it read any tab without clicking the AIOS icon each time**. Chrome then shows its own warning ("read and change all your data on all websites") and you decide. AIOS still reads a page only when you ask it to. The switch **Read the current tab by itself when my message is about it** (on by default) controls the automatic reading described above.

While reading, the page is scrolled down a screen at a time (about 6 seconds at most) so text that loads as you scroll is included, and then put back where you were. The extension prefers the article itself over menus, ads and footers.

## Privacy and safety

- **Only when you ask.** The extension reads a page only when you press ＋ Page / ＋ Selection / ＋ Screenshot or use the right-click menu. It reads the **visible text only**: it never reads form fields (passwords included), hidden text, scripts or other tabs.
- **Only to your AIOS.** What you share goes to your company's AIOS address and nowhere else; the extension has no analytics and no other servers. (Your AIOS then sends it to the AI provider your administrator chose.)
- **Only that address.** Chrome asks you to allow the one AIOS address when you connect. The extension cannot reach any other site.
- **A limited key.** The personal token can use agents, give tasks and decide approvals. It **cannot** manage people, providers, settings or tokens, so a lost laptop cannot take over your workspace. Revoke it any time in AIOS (Settings → Browser extension). It is stored only in this browser's extension storage (not synced). Changing your AIOS password disconnects all your tokens.
- **Approvals need two deliberate clicks**, and you can open the full request in AIOS to edit it first.

## For administrators: distributing it

- **Easiest:** share the zip and the install steps above. No store account needed.
- **Auto-updating, for everyone:** publish it on the Chrome Web Store as **Unlisted** (one-time $5 developer fee), see `STORE.md` for the listing text, permission explanations and privacy policy. Colleagues install it with one click and get updates automatically.
- **Managed company PCs:** Chrome can force-install an extension through policy (`ExtensionInstallForcelist`), from the store or from your own update server.

## For developers

```powershell
cd extension
npm install
npm run build      # builds into dist/ (load that folder as an unpacked extension)
npm run watch      # rebuild on every change
npm test           # unit tests (text renderer, page reader, API client, address handling)
npm run zip        # build and package releases/aios-extension-v<version>.zip
```

How it is put together: `src/background.ts` (service worker: right-click menu, approval badge, notifications), `src/sidepanel.ts` (the three tabs), `src/options.ts` (connect page), `src/api.ts` (the AIOS client; the token is sent only to the configured address, with no cookies and no redirects), `src/markdown.ts` (replies are rendered by a small escaping renderer, so model output can never inject markup), `src/inject.ts` (the function Chrome runs inside a page to read its visible text).

`dev/chrome-stub.js` and `scripts/harness.mjs` let the real screens run in an ordinary browser tab against a real AIOS for manual testing; they are never part of the shipped extension.
