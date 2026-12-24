# Chrome Web Store listing: AIOS Assistant

Use this text when you publish (Developer Dashboard → New item → upload `releases/aios-extension-v<version>.zip`).
Choose **Visibility: Unlisted** (anyone with the link can install it; it does not appear in search) or **Private** (only people in your Google Workspace domain or a tester list).

## Name
AIOS Assistant

## Summary (max 132 characters)
Use your company's AIOS agents from any page: ask about what you read, give tasks, and approve agent actions.

## Description
AIOS Assistant connects Chrome to your company's own AIOS (AI Management Operating System).

• Chat with your company's AI agents in the side panel.
• Share the page you are reading, the text you selected, or a screenshot with one click.
• Right-click text or a page and choose "Ask AIOS".
• Give a task and let AIOS pick the right agent or team.
• See how many agent actions are waiting for your approval on the toolbar icon, review them, and approve or reject them with two deliberate clicks. Get a notification when a new one arrives.

This extension only works with an AIOS server run by your organization. You need its address and a personal token from your AIOS administrator or from AIOS → Settings → Browser extension.

Your privacy: the extension reads a web page only when you ask it to, and only the visible text (never form fields or passwords). What you share is sent only to your organization's AIOS server. There is no analytics and no other server.

## Category
Productivity

## Single purpose
Connect the browser to the user's organization's AIOS server so the user can chat with AI agents about what they are viewing, give tasks, and review agent actions that need approval.

## Permission justifications
| Permission | Why it is needed |
|---|---|
| `storage` | Saves the AIOS address, the personal token and small interface preferences in this browser. Nothing is synced. |
| `sidePanel` | The assistant lives in Chrome's side panel. |
| `activeTab` | Lets the extension read the current page or capture a screenshot only after the user invokes it on that page (toolbar icon, shortcut, right-click menu). |
| `scripting` | Runs a small function in the current page to read its visible text, only when the user asks. |
| `contextMenus` | Adds "Ask AIOS about this page / selection" to the right-click menu. |
| `alarms` | Checks once a minute for agent actions waiting for approval to update the toolbar badge. |
| `notifications` | Shows a desktop notification when an agent action needs approval (can be switched off in settings). |
| Optional host permission (`https://*/*`, `http://*/*`) | Requested at run time for **one** address only: the user's own AIOS server, so the extension can talk to it. It is never used for other sites. |

## Privacy policy
(Host this text at a URL on your own site or in AIOS, and paste the link into the dashboard.)

**AIOS Assistant privacy policy**

AIOS Assistant is a browser extension that connects Chrome to an AIOS server operated by your own organization. The developer of the extension does not receive any data.

*What the extension handles.* When you use it, the extension handles: the text of the web page or the text you selected or a screenshot of the visible tab, but only when you press the button or menu item that shares it; the messages you type; your AIOS address; and your personal access token.

*Where it goes.* Shared page content and messages are sent only to the AIOS server address you configured. The server then processes them with the AI providers chosen by your organization's administrator; their handling is governed by your organization's agreements with those providers. The extension itself sends nothing anywhere else and contains no analytics, advertising or tracking.

*What is stored.* The AIOS address, your token and small interface settings are stored in this browser's local extension storage and are not synced to other devices. Page text is held in memory only while you compose a message. Chats are stored on your organization's AIOS server under your account.

*What it does not do.* It does not read form fields or passwords, does not read pages in the background, does not read other tabs, and does not sell or share data.

*Your choices.* You can disconnect in the extension's settings (this removes the token from the browser), revoke the token in AIOS, or uninstall the extension at any time.

Contact: your AIOS administrator.

## Screenshots to take (1280×800)
1. The side panel next to a news article with a summary reply.
2. The Approvals tab with a pending email.
3. The Tasks tab with a finished task.
4. The settings page after connecting.
