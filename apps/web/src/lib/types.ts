export type ProviderType = "ollama" | "openai_compatible" | "openai" | "anthropic" | "google" | "mock";

export interface Provider {
  id: string; name: string; type: ProviderType; baseUrl: string | null;
  enabled: boolean; hasApiKey: boolean; _count: { models: number };
}

export interface AiModel {
  id: string; modelId: string; displayName: string; inputPricePerM: number; outputPricePerM: number;
  enabled: boolean; supportsVision: boolean; supportsImageOutput: boolean; tier: "fast" | "balanced" | "strong" | null; provider: { id: string; name: string; type: ProviderType; enabled: boolean };
}

export type AgentStatus = "DRAFT" | "ACTIVE" | "PAUSED" | "RETIRED";

export interface AgentVersion {
  id: string; version: number; instructions: string; aiModelId: string; temperature: number | null;
  maxOutputTokens: number | null; webSearch: boolean; reasoning: string | null; tools: string[] | null; fallbackModelIds: string[] | null; changeNote: string | null;
  maxCostUsd: number | null; maxSteps: number | null; maxRuntimeSec: number | null;
  allowedEmailDomains: string[] | null; allowedApiHosts: string[] | null; approveAllActions: boolean; dataSourceIds: string[] | null; knowledgeCollectionIds: string[] | null; integrationIds: string[] | null; createdAt: string; aiModel: { id: string; displayName: string };
}

export interface Agent {
  id: string; name: string; role: string; description: string | null; status: AgentStatus;
  currentVersionId: string | null; updatedAt: string; version?: number; model?: string; versions?: AgentVersion[];
}

export interface RunResult {
  text: string; model: string; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number; version: number; conversationId: string; messageId?: string; sources: Source[]; steps: ResearchStep[]; fallbacks: string[]; images: string[];
}

export const PROVIDER_LABELS: Record<ProviderType, { label: string; hint: string; needsKey: boolean; defaultUrl?: string }> = {
  ollama: { label: "Ollama (free, local)", hint: "Runs open-source models on this computer. No key needed.", needsKey: false, defaultUrl: "http://localhost:11434" },
  openai_compatible: { label: "Custom API (OpenAI-compatible)", hint: "Any API that follows the OpenAI format: enter its base URL (usually ending in /v1) and key. Use a preset below or type your own.", needsKey: true },
  google: { label: "Google Gemini (free tier)", hint: "Current Gemini models. Get a free key at aistudio.google.com → Get API key. Give agents the Research tools for web research.", needsKey: true },
  openai: { label: "OpenAI", hint: "Paid API key.", needsKey: true },
  anthropic: { label: "Anthropic Claude", hint: "Paid API key.", needsKey: true },
  mock: { label: "Mock (offline testing)", hint: "Echo model for testing without any AI service.", needsKey: false },
};

export const STATUS_STYLE: Record<AgentStatus, string> = {
  DRAFT: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
  ACTIVE: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  PAUSED: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  RETIRED: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
};

export const usd = (n: number) => (n === 0 ? "$0" : n < 0.01 ? `$${n.toFixed(5)}` : `$${n.toFixed(2)}`);

export const AGENT_TEMPLATES = [
  { name: "Researcher", role: "a research specialist", tools: ["web_search", "read_page", "wikipedia"], instructions: "Research the topic you are given. Search first, read the most relevant sources, then give a clear summary with key facts, dates and open questions. Cite every source you used. Be accurate and say when you are unsure." },
  { name: "Analyst", role: "a business analyst", instructions: "Analyse the information you are given. Identify patterns, risks and opportunities. Finish with 3 clear recommendations." },
  { name: "Writer", role: "a professional writer", instructions: "Turn the material you are given into clear, well-structured text for a business audience. Use headings and short paragraphs." },
  { name: "Reviewer", role: "a quality reviewer", instructions: "Review the text you are given for accuracy, clarity and completeness. List problems found and suggest specific fixes." },
];

export interface Source { url: string; title?: string }

export interface CallMeta {
  editedByPerson?: boolean;
  model: string; version: number; inputTokens: number; outputTokens: number; costUsd: number; latencyMs: number;
  sources?: Source[];
  steps?: ResearchStep[];
  /** Models that failed before this one answered. */
  fallbacks?: string[];
}

export interface ResearchStep { tool: string; input: string; ok: boolean; detail?: string }

export type Risk = "low" | "medium" | "high";

export const AGENT_TOOLS: { name: string; label: string; hint: string; risk: Risk }[] = [
  { name: "web_search", label: "Web search", risk: "low", hint: "Find current pages and news (free: Bing News + Wikipedia; better with a Tavily or Brave key)" },
  { name: "read_page", label: "Read web pages", risk: "low", hint: "Open a page and read its text to check facts" },
  { name: "wikipedia", label: "Wikipedia", risk: "low", hint: "Background facts, definitions and history" },
  { name: "create_image", label: "Create images", risk: "medium", hint: "Draw pictures with Pollinations.ai (prompts are sent to that service)" },
  { name: "http_request", label: "Call web APIs", risk: "medium", hint: "GET runs at once; POST, PUT, PATCH and DELETE wait for approval in the Control Center" },
  { name: "database_query", label: "Query company databases", risk: "medium", hint: "Read-only SELECT queries on the data sources you give the agent (Security page); up to 100 rows" },
  { name: "read_file", label: "Read company files", risk: "medium", hint: "List a folder and read text files from the folder data sources you give the agent. Secret files are never readable" },
  { name: "search_knowledge", label: "Search company knowledge", risk: "low", hint: "Find passages in the document collections you give the agent (below). Read-only" },
  { name: "recall_memory", label: "Recall shared memory", risk: "low", hint: "Read facts, decisions and preferences people and agents saved. Notes an agent saved are marked unverified until a person confirms them" },
  { name: "remember", label: "Save to shared memory", risk: "medium", hint: "Save a short note for later. People review every note on the Memory page, and other agents only see it after a person confirms it" },
  { name: "send_email", label: "Send email", risk: "high", hint: "Every email waits for approval (and can be edited) in the Control Center. Needs SMTP_URL in apps/api/.env" },
];

export const RISK_STYLE: Record<Risk, string> = {
  low: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  medium: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  high: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
};

export interface Approval {
  id: string; agentId: string; agentName: string; source: string; tool: string; risk: Risk; summary: string;
  input: Record<string, unknown>; status: "PENDING" | "RUNNING" | "REJECTED" | "DONE" | "FAILED";
  result: unknown; error: string | null; note: string | null; decidedAt: string | null; createdAt: string;
}

export interface LiveRun {
  id: string; agentId: string; agentName: string; source: string; label: string; startedAt: number; activity: string; steps: number;
}

export interface DataSource {
  id: string; name: string; description: string | null; type: "sqlite" | "postgres" | "folder"; path: string | null; hasSecret: boolean; enabled: boolean; createdAt: string;
}

export interface KnowledgeCollection {
  id: string; name: string; description: string | null; documentCount: number; chunkCount: number; createdAt: string;
}

export interface KnowledgeDocument {
  id: string; collectionId: string; title: string; fileName: string | null; source: "file" | "text" | "url"; sourceUrl: string | null;
  mediaType: string | null; sizeBytes: number; charCount: number; chunkCount: number; createdAt: string;
}

export interface Passage {
  chunkId: string; documentId: string; documentTitle: string; collectionId: string; collectionName: string; position: number; text: string; score: number;
}

export interface MemoryItem {
  id: string; scope: "company" | "agent"; agentId: string | null; agentName: string | null; kind: "fact" | "decision" | "preference"; content: string;
  verified: boolean; source: "person" | "agent"; createdByAgentName: string | null; createdAt: string; updatedAt: string;
}

export interface Alert { id: string; severity: "warning" | "critical"; kind: "budget" | "forecast" | "errors" | "quality"; title: string; detail: string; agentId?: string }
export interface AgentStat { calls: number; errors: number; successRate: number; avgLatencyMs: number; p95LatencyMs: number; costUsd: number; tokens: number; thumbsUp: number; thumbsDown: number }
export interface Overview {
  days: number;
  totals: Omit<AgentStat, "thumbsUp" | "thumbsDown"> & { thumbsUp: number; thumbsDown: number };
  daily: { date: string; calls: number; errors: number; costUsd: number; avgLatencyMs: number; thumbsUp: number; thumbsDown: number }[];
  byAgent: (AgentStat & { agentId: string | null; name: string })[];
  byModel: (AgentStat & { modelId: string; name: string })[];
  topErrors: { message: string; count: number }[];
}
export interface TestCaseInput { prompt: string; expectation: string }
export interface RunSummary { id: string; status: "running" | "done" | "failed"; avgScore: number | null; passRate: number | null; versionNumber: number; costUsd?: number; startedAt: string; finishedAt?: string | null; error?: string | null }
export interface TestSetSummary { id: string; name: string; agentId: string; agent: { name: string }; _count: { cases: number }; runs: RunSummary[] }
export interface TestSetDetail { id: string; name: string; agent: { id: string; name: string }; cases: (TestCaseInput & { id: string })[]; runs: RunSummary[] }
export interface EvalResultRow { id: string; prompt: string; expectation: string; answer: string | null; score: number | null; reason: string | null; passed: boolean; error: string | null; previousScore: number | null; regressed: boolean; costUsd: number; latencyMs: number }
export interface EvalRunDetail extends RunSummary { results: EvalResultRow[]; regressions: number; change: number | null; previous: { id: string; versionNumber: number; avgScore: number | null; passRate: number | null } | null; testSet: { id: string; name: string; agent: { name: string } } }
export interface RoutingRank { id: string; name: string; score: number; excluded: boolean; qualitySource: "evaluations" | "tier"; estCostPerCallUsd: number; avgLatencyMs: number | null; calls: number; why: string }
export interface RoutingOverview { mode: string; modes: { id: string; label: string }[]; untiered: string[]; tiers: { tier: "fast" | "balanced" | "strong"; usedTier: string | null; ranking: RoutingRank[] }[] }
export interface Expense { id: string; name: string; vendor: string | null; amountUsd: number; period: "monthly" | "yearly" | "one_time"; active: boolean; monthlyEquivalentUsd: number; thisMonthUsd: number }
export interface ExpenseList { items: Expense[]; monthlyRecurringUsd: number; thisMonthSubscriptionsUsd: number; modelUsageUsd: number; totalThisMonthUsd: number }
export interface Budget { month: string; budgetUsd: number | null; hardStop: boolean; spentUsd: number; forecastUsd: number; usedPercent: number | null; daysLeft: number }

export interface ControlStatus { halted: boolean; haltedAt: string | null; pendingApprovals: number; runs: LiveRun[] }

export interface ConversationSummary {
  id: string; title: string; updatedAt: string; agentId: string; agent: { name: string }; _count: { messages: number };
}

export interface ConversationDetail {
  id: string; title: string; agent: { id: string; name: string };
  messages: { id: string; role: "user" | "assistant"; content: string; meta: CallMeta | null; attachments: string[] | null; rating: number | null; createdAt: string }[];
}

/** "v2 · llama3.2 · 512 tokens · $0 · 61.2s" under each reply. */
export const metaLine = (m: CallMeta) =>
  `v${m.version} · ${m.model}${m.fallbacks?.length ? ` (backup: ${m.fallbacks.length} model${m.fallbacks.length > 1 ? "s" : ""} failed first)` : ""}` +
  ` · ${m.inputTokens + m.outputTokens} tokens · ${usd(m.costUsd)} · ${(m.latencyMs / 1000).toFixed(1)}s`;

export function timeAgo(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return new Date(iso).toLocaleDateString();
}

/** Quick-fill presets for the Custom API form. All speak the OpenAI format. */
export const CUSTOM_API_PRESETS = [
  { name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  { name: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  { name: "DeepSeek", baseUrl: "https://api.deepseek.com/v1" },
  { name: "Together AI", baseUrl: "https://api.together.xyz/v1" },
  { name: "LM Studio (local)", baseUrl: "http://localhost:1234/v1" },
];

export type TaskStatus = "ROUTING" | "RUNNING" | "DONE" | "FAILED";
export type Priority = "low" | "medium" | "high" | "critical";

export interface Task {
  id: string; title: string; description: string; status: TaskStatus; priority: Priority;
  complexity: "simple" | "moderate" | "complex"; modelTier: "fast" | "balanced" | "strong" | null;
  agentId: string | null; agent: { id: string; name: string } | null;
  plannedModel: string | null; answeredBy: string | null; routedBy: string | null; routerReason: string | null; routingMs: number | null;
  result: string | null; resultMeta: CallMeta | null; error: string | null; conversationId: string | null; workflowRunId: string | null;
  startedAt: string | null; finishedAt: string | null; createdAt: string; userId: string;
}

export interface TaskSummary {
  total: number; running: number; done: number; failed: number; urgentOpen: number;
  needsAttention: { id: string; title: string; status: TaskStatus; priority: Priority; error: string | null; agent: { name: string } | null }[];
}

export const PRIORITY_STYLE: Record<Priority, string> = {
  critical: "bg-red-600 text-white",
  high: "bg-orange-100 text-orange-800 dark:bg-orange-950 dark:text-orange-300",
  medium: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  low: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400",
};

export const TASK_STATUS_STYLE: Record<TaskStatus, string> = {
  ROUTING: "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300",
  RUNNING: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  DONE: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  FAILED: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
};

export const TIER_LABEL = { fast: "Fast", balanced: "Balanced", strong: "Strong" } as const;

export interface WorkflowStep { agentId: string; name: string; instruction: string; agentName?: string }

export interface Workflow {
  id: string; name: string; description: string | null; steps: WorkflowStep[]; updatedAt: string; _count?: { runs: number };
}

export type RunStatus = "RUNNING" | "PAUSED" | "WAITING" | "DONE" | "FAILED" | "CANCELLED";
export type StepStatus = "PENDING" | "RUNNING" | "DONE" | "FAILED" | "SKIPPED";

export interface WorkflowRunStep {
  id?: string; index: number; agentId?: string | null; agentName: string; name: string; instruction?: string; status: StepStatus;
  output?: string | null; meta?: CallMeta | null; error?: string | null; startedAt?: string | null; finishedAt?: string | null;
}

export interface WorkflowRun {
  id: string; name: string; input: string; status: RunStatus; output: string | null; error: string | null;
  workflowId: string | null; taskId: string | null; cancelRequested: boolean; pausedReason: string | null; createdAt: string; finishedAt: string | null;
  steps: WorkflowRunStep[];
}

export const STEP_STYLE: Record<StepStatus | RunStatus, string> = {
  PENDING: "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400",
  RUNNING: "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300",
  DONE: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  FAILED: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
  SKIPPED: "bg-zinc-100 text-zinc-400 line-through dark:bg-zinc-800",
  CANCELLED: "bg-zinc-200 text-zinc-600 dark:bg-zinc-700 dark:text-zinc-300",
  PAUSED: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
  WAITING: "bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300",
};

export interface Integration {
  id: string; type: "mcp" | "slack"; name: string; url: string | null; hasSecret: boolean; enabled: boolean; requireApproval: boolean;
  tools: { name: string; description: string }[]; lastCheckedAt: string | null; lastError: string | null; createdAt: string;
}
