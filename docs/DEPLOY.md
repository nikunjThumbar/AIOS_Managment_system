# Running AIOS for your team (office and home)

This guide takes AIOS from "works on my PC" to "my colleagues use it every day, safely".

## 1. Decide where it runs

AIOS is one program (a web app plus an API). It needs a computer that is **on whenever people use it**.

| Option | Best for | Cost | Notes |
|---|---|---|---|
| **An office PC or small server** | Getting started | Free | Must stay on and connected. Colleagues in the office use it directly. |
| **A cloud server (VPS)** | Always on, from anywhere | Roughly $5–10 a month | Real HTTPS, proper backups. Recommended once people depend on it. |
| **Office PC + a tunnel** | Office **and** home, no server to rent | Free tiers exist (check current limits) | Colleagues at home reach the office PC securely. See section 3. |

For "office and home", the simplest path is: **run it on one always-on PC and connect it through Cloudflare Tunnel (section 3)**. Move to a VPS later if you outgrow it.

## 2. Install and start (production mode)

Requirements: Node.js 20 or newer. On the computer that will run AIOS:

```powershell
npm install
npm run build
```

Edit `apps/api/.env` (copy `apps/api/.env.example` first if needed):

| Setting | What to do |
|---|---|
| `JWT_SECRET` | **At least 32 characters.** Make one: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`. Changing it signs everyone out, nothing else. |
| `ENCRYPTION_KEY` | Already set. **Keep a copy somewhere safe.** Without it the saved AI provider keys cannot be read. |
| `SMTP_URL`, `SMTP_FROM` | Optional. Lets AIOS email approval requests and send approved emails. |
| `ALLOW_REGISTRATION` | Leave it out. Registration is closed once the first workspace exists; administrators add colleagues in Settings. |

Check everything, then start:

```powershell
npm run doctor     # lists what to fix before sharing
npm start          # production mode; the web app is on http://localhost:3000
```

The API listens on this computer only (port 4000). **Only the web port (3000) is meant to be reachable.** If you change `API_PORT`, set `API_URL` to match when you run `npm run build` (the web app remembers it from the build).

Starting automatically when Windows starts (run once, as administrator, adjusting the folder):

```powershell
schtasks /Create /TN "AIOS" /SC ONSTART /RU SYSTEM /TR "cmd /c cd /d C:\xampp\htdocs\AI_managment-systmes && npm start >> aios.log 2>&1"
```

After you update the code (`git pull`): `npm install`, `npm run build`, then restart.

## 3. Let colleagues reach it

### Inside the office
Find the computer's address (`ipconfig`, look for the IPv4 address, for example `192.168.1.25`). Colleagues open `http://192.168.1.25:3000`. Allow port 3000 in Windows Firewall for the private network only:

```powershell
New-NetFirewallRule -DisplayName "AIOS web" -Direction Inbound -Protocol TCP -LocalPort 3000 -Profile Private -Action Allow
```

### From home (recommended: Cloudflare Tunnel)
A tunnel gives you an HTTPS address such as `https://aios.yourcompany.com` **without opening any port on your router**.
1. You need a domain name (about $10 a year) added to a free Cloudflare account.
2. In Cloudflare, create a Tunnel and point it at `http://localhost:3000` (Cloudflare's dashboard shows the install command for `cloudflared`).
3. Optional but good: add a Cloudflare Access rule so that only your colleagues' email addresses can even see the login page. Check Cloudflare's current free-plan limits.

AIOS notices HTTPS automatically and marks its sign-in cookie secure.

### Other ways
- **Tailscale**: a private network between your devices. Easy, no domain needed. Check its current limits for free team use.
- **A VPS with Caddy** in front of AIOS: automatic HTTPS. Use PostgreSQL there (see the roadmap).

## 4. Add your colleagues

1. Sign in as the owner. **Settings → Members**: add each person's email, name and a first password. Give most people **Operator** (can use agents) or **Viewer**. Keep **Admin/Owner** to one or two people.
2. Tell them to change the password: **Settings → Change my password**.
3. Forgot a password? An admin uses **Reset password** next to the name. Someone leaves? **Remove**: access ends immediately.
4. Add a second owner or admin so you are never locked out.

Good to know:
- Chats are **private to each person**. Agents, models and workflows are shared.
- A wrong password 8 times locks that account for 15 minutes.
- Risky agent actions (emails, changing data) wait for approval in **Control Center**. The red **Stop all agents** button stops everything.

## 5. Back up

```powershell
npm run backup                          # saves to the backups folder (keeps the newest 14)
npm run backup -- --to D:\AIOS-backups  # another drive or a synced folder
```

A backup holds the database, uploaded images and `.env`. **Treat it as secret** (it contains your keys). Schedule it every night:

```powershell
schtasks /Create /TN "AIOS backup" /SC DAILY /ST 22:00 /TR "cmd /c cd /d C:\xampp\htdocs\AI_managment-systmes && npm run backup"
```

To restore: stop AIOS, copy `dev.db` and `storage` from the backup into `apps/api`, copy `env.txt` to `apps/api/.env`, start AIOS.

## 6. Things to know about cost and privacy

- **Shared free quotas.** Everyone uses the same AI provider keys. Free tiers (for example Groq's daily token limit) run out quickly with several people. Plan for a paid key, or use several providers (AIOS falls back automatically).
- **Where prompts go.** What people type goes to the AI provider you choose (Gemini, Groq, Pollinations, …). Free tiers of some providers may use prompts to improve their models. Read their terms before people paste customer data, or use a paid tier.
- **Test data.** Automated tests use their own database (`test.db`). `npm run clean:tests` removes old test leftovers from the real database (it shows what it would remove first; make a backup before `--yes`).

## 7. The Chrome extension

See `extension/README.md` for installing it and for publishing it to your colleagues.
