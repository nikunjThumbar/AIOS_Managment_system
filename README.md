# AIOS — AI Management Operating System

Control system for a company's AI agents: manage agents and models, run tasks and multi-agent workflows, keep humans in control with approvals and a kill switch, and track cost. See [ROADMAP.md](ROADMAP.md) for what is built and what is next.

## What is in this repository
- `apps/web` — Next.js 16 + React 19 + Tailwind 4 (port 3000; proxies `/api/*` to the API)
- `apps/api` — NestJS 12 + Prisma 7 (port 4000, this computer only)
- `extension` — the **Chrome extension** (side-panel chat, "ask about this page", tasks, approvals). See [extension/README.md](extension/README.md)
- `docs/DEPLOY.md` — **sharing AIOS with your team** (office and home access, users, backups)
- `scripts` — `start`, `backup`, `doctor`, `clean-test-data`
- Database — SQLite (`apps/api/dev.db`); PostgreSQL later by changing the Prisma provider and `DATABASE_URL`

## Run it (development)
```bash
npm install
cp apps/api/.env.example apps/api/.env     # then set JWT_SECRET (32+ characters) and ENCRYPTION_KEY
npm run db:migrate
npm run dev                                 # http://localhost:3000
```
The first person to register becomes the owner; after that registration is closed and administrators add colleagues in **Settings → Members**.

## Run it for your team (production)
```bash
npm run build
npm run doctor      # tells you what to fix before sharing
npm start           # http://localhost:3000 (share this address)
npm run backup      # database + images + settings, keeps the newest 14
```
Details, including reaching it from home and starting it with Windows, are in [docs/DEPLOY.md](docs/DEPLOY.md).

## Test
```bash
npm test -w api              # unit tests
npm run test:e2e -w api      # integration tests (they use their own database, test.db)
npm test --prefix extension  # extension tests
```
