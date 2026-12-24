# AIOS — AI Management Operating System · Roadmap v2

## 1. Vision

AIOS is the **control system for a company's AI workforce**. It is where a company:

- creates AI agents and gives each one a role,
- connects those agents into workflows,
- runs them on the best model for each job (OpenAI, Claude, Gemini, open-source),
- watches their quality, speed and cost,
- and keeps humans in charge: who can do what, what needs approval, and a stop button for everything.

> AIOS is to AI agents what an HR + operations department is to employees: hiring, roles, teamwork, supervision, budgets, rules and records.

## 2. Core modules

| # | Module | Main question it answers |
|---|---|---|
| 1 | **Agent Management** | Who are our agents, what is each one's job, and are they running? |
| 2 | **Workflow Management** | How do agents work together to finish a job? |
| 3 | **Model Management** | Which AI model does each agent and task use? |
| 4 | **Performance Monitoring** | Are the agents doing good work, fast, without errors? |
| 5 | **Cost Management** | What are we spending, and can a cheaper model do it as well? |
| 6 | **Security & Permissions** | What may each agent see and do, and when must a human approve? |
| 7 | **Memory & Knowledge** | What does the company know, and what happened before? |
| 8 | **Human Control Center** | Where do people review, approve, step in and stop agents? |

### How they fit together

```
                 ┌──────────────── 8. Human Control Center ────────────────┐
                 │   approvals · interventions · stop / pause · reviews    │
                 └──────────────────────────▲──────────────────────────────┘
                                            │
  2. Workflows ──► 1. Agents ──► 6. Security & Permissions ──► Tools / actions
   (steps)          (role,             (policy check on                │
                    prompt, tools)      every action)                  │
                       │                                               │
                       ▼                                               ▼
               3. Model Gateway  ◄──── 7. Memory & Knowledge (context in, results out)
       OpenAI · Claude · Gemini · Ollama
                       │
                       ▼
     every call is logged ──► 4. Performance Monitoring + 5. Cost Management
```

The key design decision: **every model call and every agent action goes through one central gateway.** That single path is what makes monitoring, cost tracking, permissions and the stop button possible.

## 3. Module details

### 1. Agent Management
- Agent registry: name, role, goal, instructions (system prompt), assigned model, allowed tools, memory scope, owner.
- Lifecycle: **Draft → Active → Paused → Retired**.
- Versioning: every change to an agent's prompt, model or tools creates a new version you can roll back to.
- Agent templates: Researcher, Analyst, Writer, Reviewer, Support, Data extractor.
- Playground: test an agent with sample input before activating it.
- Triggers: manual, scheduled, webhook/API, or as a workflow step.

### 2. Workflow Management
- A workflow is a chain of steps; each step is an agent, a tool, a condition or a human approval.
- v1: **sequential pipelines** (Research → Analyse → Write → Review).
- v2: branching (if/else), parallel steps, loops with limits, retries.
- v3: visual drag-and-drop builder.
- Each step's output is passed as input to the next step and is saved.
- Run history: every run, every step, inputs, outputs, timing, cost.

### 3. Model Management
- Provider connections: **OpenAI, Anthropic Claude, Google Gemini, Ollama/local, any OpenAI-compatible API**. API keys are stored encrypted.
- Model catalogue: context size, price per 1M input/output tokens, abilities (vision, tools, JSON output), speed.
- One common interface (adapter per provider) so agents don't depend on a vendor.
- Fallback chain: if model A fails or times out, try model B.
- Routing (later): pick a model per task by quality score, cost and speed (links to modules 4 and 5).

### 4. Performance Monitoring
- Logged per call and per run: latency, tokens, errors, retries, success/failure, completion rate.
- Quality:
  - human ratings (👍/👎 and 1–5 scores in the Control Center),
  - automatic checks (valid format, required fields present),
  - **AI judge** scoring against a rubric,
  - test sets: fixed inputs with expected outputs, re-run when an agent or model changes.
- Dashboards per agent, workflow and model; alerts on error spikes or quality drops.

### 5. Cost Management
- Cost of every call, calculated from model prices and tokens.
- Totals by agent, workflow, model, provider, team and month.
- Budgets with soft limits (warning) and hard limits (block or downgrade the model).
- Subscription and fixed expense records (e.g., ChatGPT Team seats).
- **Smart routing:** use the cheapest model whose measured quality on that task stays above a set threshold.
- Forecast of month-end spend.

### 6. Security & Permission Management
- Users: roles Owner, Admin, Operator, Reviewer, Viewer.
- Agents: a **policy** per agent listing
  - which data sources and memory it can read,
  - which tools and actions it can use,
  - its limits (max cost per run, max steps, max runtime).
- Action risk levels: **low** (runs automatically), **medium** (logged and notified), **high** (needs human approval).
- Secrets vault for API keys and integrations; agents never see raw keys.
- Full audit log of who or what did what, and when; it cannot be edited.
- Basic guardrails: detect personal data, block prompt-injection patterns in tool inputs.

### 7. Memory & Knowledge Management
- **Knowledge base:** upload documents, split them into chunks, and embed them for search (RAG), organised into collections with access control.
- **Shared memory:** facts, decisions and preferences that agents save and reuse.
- **Task history:** past runs and their results, searchable.
- Memory scopes: per agent, per workflow, per team, company-wide.
- Review: humans can see, edit and delete what agents have remembered.

### 8. Human Control Center
- **Approval inbox:** pending high-risk actions with context and Approve / Edit / Reject buttons.
- **Live runs:** see what each agent is doing right now.
- **Intervene:** pause a run, edit a step's output, then resume.
- **Kill switch:** stop one run, one agent, one workflow, or **all agents at once**.
- **Review queue:** rate outputs (feeds module 4).
- Notifications: in-app and email (Slack later).

## 4. Tech stack (TypeScript)

| Layer | Choice |
|---|---|
| Language | TypeScript everywhere (Node 24) |
| Web | Next.js 16 + React 19 + Tailwind 4 (`apps/web`) |
| API | NestJS 12 (`apps/api`), npm workspaces monorepo |
| Database | Prisma 7 · SQLite in dev → PostgreSQL + pgvector before Phase 4 |
| Model access | Own gateway over Vercel AI SDK (or `@nestjs/ai`): OpenAI, Claude, Gemini, Ollama |
| Agent jobs | BullMQ + Redis (Phase 1), for pause / resume / cancel |
| Workflow builder | React Flow (Phase 3) |
| Live updates | WebSockets (Phase 2) |
| Local services | Docker for PostgreSQL and Redis |

## 5. First database tables

| Area | Tables |
|---|---|
| Core | `organizations`, `users`, `organization_user` (role), `audit_logs` |
| Models (3) | `providers`, `provider_credentials` (encrypted), `models` (prices, abilities) |
| Agents (1) | `agents`, `agent_versions`, `agent_tools` |
| Tools / security (6) | `tools`, `agent_policies`, `approval_rules` |
| Workflows (2) | `workflows`, `workflow_versions`, `workflow_steps` |
| Execution | `runs`, `run_steps`, `model_calls` (tokens, cost, latency, error) |
| Control (8) | `approvals`, `interventions`, `kill_switches` |
| Monitoring (4) | `evaluations`, `test_sets`, `test_cases`, `ratings` |
| Cost (5) | `budgets`, `expenses`, `usage_daily` |
| Memory (7) | `knowledge_collections`, `documents`, `chunks` (embeddings), `memories` |

## 6. Build phases

Phases are ordered so that each one builds on the last, and **safety comes before power**. The stop button and approval inbox exist before agents can take real actions.

### Phase 0 — Foundation ✅ done (2026-12-16)
- [x] Monorepo: Next.js web + NestJS API, `/api` proxied through the web app
- [x] Register (creates user + organization as OWNER), login, logout, session cookie (JWT, httpOnly)
- [x] Roles VIEWER < REVIEWER < OPERATOR < ADMIN < OWNER, enforced by a global guard
- [x] Members: add, change role (last-owner protection)
- [x] Append-only audit log + viewer in Settings (ADMIN+)
- [x] App shell: sidebar with the 8 modules, dashboard, module pages, dark mode
- [x] E2E tests for auth, roles and audit
- [ ] Switch to PostgreSQL (XAMPP MySQL's system tables are damaged; SQLite used meanwhile)

### Phase 1 — Models + Agents ✅ done (2026-12-16) · *modules 3, 1, and basic 4/5*
Free / open-source only: Vercel AI SDK (Apache-2.0), Ollama for local models, free-tier APIs optional.
- [x] Providers: Ollama, any OpenAI-compatible API (Groq, OpenRouter, LM Studio…), Gemini, OpenAI, Claude, plus a Mock model for offline testing
- [x] API keys encrypted at rest (AES-256-GCM), never returned to the browser
- [x] Test connection + auto-sync of the provider's model list
- [x] Model catalogue with prices per 1M tokens, enable/disable, one-click test
- [x] **Model gateway**: every call logged with tokens, cost, latency and errors
- [x] Agents: create from templates (Researcher, Analyst, Writer, Reviewer), edit, versions, rollback
- [x] Lifecycle Draft → Active → Paused → Retired; paused/retired agents cannot run
- [x] Agent playground with per-reply tokens, cost and time
- [x] Saved chat history per agent (private to each user), resumable, listed on the dashboard
- [x] Cost page: totals, by agent, by model, recent calls
- [x] E2E test of the full flow
- [x] Custom APIs: any OpenAI-compatible endpoint (presets: Groq, OpenRouter, Mistral, DeepSeek, Together, LM Studio), edit provider URL/key, add or delete models by hand
- Ollama support stays in the code, but it is not installed here: local models lack current knowledge
- [x] Live web research: per-agent "Search the web" (Gemini + Google Search), sources shown under replies
- [x] Gemini (free tier) connected; Researcher runs on gemini-3.5-flash
- [x] **Research tools (started from Phase 2):** web_search (Bing News + Wikipedia free; Tavily/Brave with a key), read_page (with private-network protection), wikipedia; multi-step tool use, "Research steps" and sources shown under replies
- [x] Per-agent reasoning effort (Gemini thinking level)
- [x] Groq provider (free tier) with its built-in browser search on GPT-OSS models; visited pages become source links
- [x] **Automatic fallback (Model Management):** up to 2 backup models per agent, tried in order when the main model fails; every attempt logged
- [ ] Free tiers stay tight: Groq browser search uses 70k–400k tokens per run against a 200k daily limit, so heavy use still falls back to slower Gemini
- [ ] Background job queue (BullMQ + Redis) — moved to Phase 2, where pause/stop needs it

### Task Router & specialist team ✅ done (2026-12-17) · *pulled forward from Phase 3*
- [x] 13 specialist agents in one click: PHP & Laravel, Node.js, Full-Stack, Frontend & UI, Shopify, Python & AI, Mobile, Database, DevOps & Cloud, QA & Test, Security, Technical Writer, Project Manager
- [x] **Task Dashboard:** describe the work; a fast router model (≈1 s) picks the agent, priority, complexity and model strength, with keyword rules as an instant backup
- [x] Model speed tiers (Fast / Balanced / Strong) set on the Models page; the task runs on the matching model, the agent's own models as backups
- [x] Tasks run in the background, refresh live, keep the routing reason, and continue as a chat
- [x] "Needs attention" on the dashboard: failed tasks and unfinished high/critical work
- [x] Multi-agent tasks: the router proposes a team plan when a task needs several specialists

### Images ✅ done (2026-12-18)
- [x] Image uploads in chat (button or paste, up to 4 × 6 MB; PNG, JPEG, WebP, GIF checked by content), stored per organization in apps/api/storage
- [x] Images go only to models that can see them; follow-ups reuse the chat's latest image
- [x] Image generation path for image-output models (Gemini image / nano-banana): pictures saved, shown and downloadable
- [x] Models page: "Sees images" / "Creates images", guessed automatically on sync
- [x] **Image Studio** agent (Gemini 3.5 Flash): screenshot, UI, chart and document analysis with exact text reading
- [x] `create_image` tool backed by Pollinations.ai: any tool-calling agent writes a detailed prompt and the picture is attached to its reply (Image Studio has it)
- [x] Better image quality: Pollinations key on the Models page (flux model, 1024px+, no watermark)
- [ ] Images on tasks and workflow steps

### Phase 2 — Control + Security ✅ done (2026-12-18) · *modules 6, 8*
- [x] Phase 1 re-checked first: 26 live checks (providers, models, agents, versions, lifecycle, chats, costs, live research) all pass
- [x] Risk levels per tool: low runs on its own, medium runs and shows in the steps, **high waits for approval**
- [x] Tools: `http_request` (GET runs at once; POST/PUT/PATCH/DELETE need approval; private addresses blocked), `send_email` (always needs approval; `SMTP_URL` in .env), `database_query` (read-only SQL on SQLite or PostgreSQL), `read_file` (text files inside a chosen folder; secrets and binaries refused, no path traversal)
- [x] **Approval inbox** (Control Center): approve, edit then approve, or reject; AIOS carries out the action after approval; every decision audited; an edited request must still respect the agent's policy
- [x] **Kill switch**: stop one run, every run of an agent (Pause/Retire), or **Stop all** (blocks new runs until an admin resumes); red banner on every page
- [x] **Live run view**: what each agent is doing right now, steps and time, with a Stop button
- [x] Agent limits: max cost per run, max tool steps, max run time
- [x] **Agent policies**: allowed email domains, allowed API hosts, "approve everything" (reads wait too), and which data sources the agent may read
- [x] **Data sources** (Security page, admin only): databases and folders, connection details encrypted, read-only by construction (read-only connection plus SQL check), each agent sees only the sources it was given
- [x] **Pause, edit, resume** workflow runs: Pause stops the working step (it runs again on Resume); a person can correct a finished step's work and later steps build on it; cancel works while paused
- [x] **Workflows wait for approvals**: a step that asks for a risky action makes the workflow wait; after the decision it continues by itself and the next step knows what happened
- [x] Runs survive restarts: interrupted workflow runs are paused (not failed), finished steps keep their work
- [x] Approval notifications: in-app (sidebar count, dashboard card) and email to owners/admins when `SMTP_URL` is set
- [x] Mock model test commands (`mock:wait N`, `mock:call tool {json}`) so control features are tested offline
- [ ] Single chat/task runs are not resumable after a restart (they are marked failed; workflows are)
- [ ] MySQL data sources; queue-based execution (BullMQ + Redis) when more than one API server runs
- [ ] Slack notifications; per-user notification settings
- [x] Data-access policies for memory/knowledge — done in Phase 4 (per-agent collections, unverified-note rule)

**Done when:** an agent tries to send an email, the request waits, a human approves it in the inbox, and AIOS carries it out. Pressing Stop All halts every agent. ✅ Both verified live (email delivery needs `SMTP_URL`; verified with a faked mail transport).

### Sharing with a team & Chrome extension ✅ done (2026-12-18)
- [x] Registration closes after the first workspace (`ALLOW_REGISTRATION=true` to reopen); administrators add colleagues
- [x] Sign-in protection: 8 wrong passwords lock an account for 15 minutes (recorded in the audit log); same message for unknown accounts
- [x] Change my password; administrators can reset a colleague's password or remove them (access ends at once, their runs stop); cross-workspace takeover refused
- [x] Production run (`npm start`), API listens on this computer only, secure cookie detected behind HTTPS, security headers, refuses to start with a weak `JWT_SECRET`
- [x] `npm run backup` (database, images, settings), `npm run doctor` (readiness check), `npm run clean:tests`
- [x] Integration tests run on their own database (`test.db`) and storage, never on the real data; 131 test workspaces cleaned out of the real database
- [x] Deployment guide for office and home access (`docs/DEPLOY.md`)
- [x] Personal access tokens (Settings → Browser extension): hashed, shown once, revocable, expiring, limited to what an extension needs, disconnected by password change/reset/removal
- [x] **Chrome extension**: side-panel chat with any agent, share page / selection / screenshot, right-click "Ask AIOS", tasks, approvals with badge + notifications, safe reply rendering, Web Store listing text
- [ ] Chrome Web Store publication (needs the owner's developer account), Edge/Firefox packages
- [ ] Multi-user sign-in options (single sign-on), per-user budgets (Phase 5)
- [ ] PostgreSQL for larger teams

### Phase 3 — Workflows ✅ core done (2026-12-17) · *module 2*
- [x] Workflows: ordered steps, each an agent with its own job; every step gets the task plus the team's work so far (trimmed for token limits); the last step delivers the result
- [x] Workflow builder (add, reorder, remove steps) and 5 starter workflows: Build a feature, Research report, Shopify fix, Secure Laravel feature, Database change
- [x] Live run view: step timeline, outputs, models, timings, sources; cancel between steps; failures skip the remaining steps
- [x] Tasks run as a team: router team plans or a chosen saved workflow; the final result becomes a chat with the last agent; retry re-runs the team
- [ ] Conditions, parallel steps, human approval steps (after Phase 2 Control Center)
- [ ] Visual drag-and-drop builder (React Flow); schedule and webhook triggers

### Phase 4 — Memory & Knowledge (weeks 9–10) · *module 7* ✅ done (2026-12-22)
- [x] Knowledge collections; upload PDF, DOCX, TXT/Markdown/CSV, paste text, or import a web page; documents are cut into passages
- [x] Search by keywords (BM25, runs on this computer: no document is sent to any outside service, no embeddings needed). Embeddings can be added later
- [x] `search_knowledge` tool: an agent searches only the collections ticked in its own settings; passages are treated as reference text, never instructions
- [x] Shared memory: `remember` and `recall_memory` tools. Notes an agent saves are **unverified** and invisible to other agents until a person confirms them; 5 saves per run, 600 characters each
- [x] Memory page for humans: try a search, browse/preview documents, add/edit/confirm/delete notes, filters, unverified badge
- [x] Roles: viewers read, operators add, reviewers edit/confirm/delete notes, admins delete collections. Everything is in the audit log
- Limits: 6 MB per file, 500 documents per collection, scanned (picture-only) PDFs and old `.doc` files are refused with a clear reason

### Phase 5 — Monitoring & Cost intelligence (weeks 11–13) · *modules 4, 5 in full* ✅ done (2026-12-22)
- [x] Performance dashboard (Monitoring page): success rate, average and slowest-5% speed, errors, calls and cost per day / agent / model, most common errors
- [x] Human ratings: thumbs up/down on every agent reply; quality shown per agent
- [x] Monthly budget (admin), month-end forecast, daily cost chart
- [x] Alerts (computed live, shown on Dashboard, Cost and Monitoring): budget 80% / 100%, forecast over budget, error spike per agent, quality drop per agent
- [x] Test sets per agent (questions + what a good answer must contain); background runs through the real agent; AI judge scores 1–5 (pass = 4+); history per set; regressions flagged against the previous run (Evaluations page)
- [x] Hard budget stop: optional, agents refuse new runs once the monthly budget is spent
- [x] Subscription and one-off expenses (monthly / yearly / one-off) with totals next to model usage
- [x] **Smart model routing**: tasks pick the best model of the needed tier by mode (balanced / cheapest / fastest / best quality / fixed), using real failures, speed, price and evaluation scores; unreliable models are left out; explained on the Cost page
- [x] Alert emails to owners and admins (once per period per alert, needs `SMTP_URL`); push notifications not built

### Phase 6 — Production (week 14+)
- [x] Public API + webhooks so other systems can trigger agents: API keys (admin, limited to chosen agents, rate limited), `/api/v1` run / background run / status, signed webhook callbacks with retries, idempotency keys — see `docs/API.md`
- [x] Integrations: MCP servers as tools and Slack messages, with approval and per-agent access — see `docs/INTEGRATIONS.md`
- [ ] Integrations still to do: Gmail/Google Workspace
- [ ] Multi-tenant SaaS plans and billing
- [ ] Security hardening, backups, monitoring; deploy off XAMPP to a server
- [ ] Arabic/RTL + multi-language interface

## 7. Folder structure

```
apps/
  api/   NestJS: src/{auth,orgs,audit,prisma,common}, prisma/schema.prisma
         Phase 1+: src/{agents,models,gateway,workflows,security,control,memory,monitoring,cost}
  web/   Next.js: src/app/(auth) login/register · src/app/(app) dashboard, [module], settings
```

## 8. Immediate next step

**Phase 2 — Control + Security:** tools for agents, per-agent policies, approval inbox, kill switch, live runs, background job queue.
