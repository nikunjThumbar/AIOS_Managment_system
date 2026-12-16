# AIOS — AI Management Operating System

Control system for a company's AI agents. See [ROADMAP.md](ROADMAP.md).

## Stack
- `apps/web` — Next.js 16 + React 19 + Tailwind 4 (port 3000; proxies `/api/*` to the API)
- `apps/api` — NestJS 12 + Prisma 7 (port 4000)
- Database — SQLite in dev (`apps/api/dev.db`); MySQL/PostgreSQL later by changing the Prisma provider and `DATABASE_URL`

## Run
```bash
npm install
cp apps/api/.env.example apps/api/.env     # then set JWT_SECRET
npm run db:migrate
npm run dev                                 # http://localhost:3000
```

## Test
```bash
npm run test:e2e -w api
```
