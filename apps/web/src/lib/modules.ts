import { Bot, Workflow, Cpu, Activity, Wallet, ShieldCheck, Brain, Hand, Plug, type LucideIcon } from "lucide-react";

export interface AiosModule {
  slug: string;
  name: string;
  icon: LucideIcon;
  summary: string;
  phase: number;
  features: string[];
}

export const MODULES: AiosModule[] = [
  { slug: "agents", name: "Agents", icon: Bot, phase: 1,
    summary: "Create, register, activate, pause and manage AI agents, each with a clear role.",
    features: ["Agent registry with role, instructions, model and tools", "Lifecycle: Draft → Active → Paused → Retired", "Versioning and rollback", "Playground to test before activating"] },
  { slug: "workflows", name: "Workflows", icon: Workflow, phase: 3, // live
    summary: "Connect agents: one researches, another analyses, another prepares the final output.",
    features: ["Sequential pipelines, then branches and parallel steps", "Human approval steps", "Run history with step timeline", "Visual drag-and-drop builder"] },
  { slug: "models", name: "Models", icon: Cpu, phase: 1,
    summary: "Connect OpenAI, Claude, Gemini and open-source models, and pick the best one per task.",
    features: ["Encrypted provider keys", "Model catalogue with prices and abilities", "One gateway for every model call", "Fallback chains"] },
  { slug: "monitoring", name: "Monitoring", icon: Activity, phase: 5, // live
    summary: "Accuracy, response quality, execution time, errors and completion rates.",
    features: ["Latency, errors and success rate per agent", "Human ratings and AI-judge scoring", "Test sets and regression runs", "Alerts on quality drops"] },
  { slug: "cost", name: "Cost", icon: Wallet, phase: 5,
    summary: "API usage, tokens, subscriptions and expenses, with cost-effective model selection.",
    features: ["Cost of every call", "Budgets with soft and hard limits", "Month-end forecast", "Smart routing within quality limits"] },
  { slug: "security", name: "Security", icon: ShieldCheck, phase: 2,
    summary: "What each agent can access, which actions it can take, and when a human must approve.",
    features: ["Per-agent policies: data, tools, limits", "Risk levels: low, medium, high", "Secrets vault", "Tamper-proof audit log"] },
  { slug: "memory", name: "Memory", icon: Brain, phase: 4,
    summary: "Shared company knowledge, task history and decisions so agents work consistently.",
    features: ["Document knowledge base with search", "Shared facts and decisions", "Memory scopes per agent, team, company", "Human review of what agents remember"] },
  { slug: "integrations", name: "Integrations", icon: Plug, phase: 6,
    summary: "Connect outside systems: tools from MCP servers and Slack messages, under your approval rules.",
    features: ["MCP servers as agent tools", "Slack messages", "Per-agent access", "Approval before every call by default"] },
  { slug: "control", name: "Control Center", icon: Hand, phase: 2,
    summary: "Review decisions, approve sensitive actions, intervene and stop agents at any time.",
    features: ["Approval inbox", "Live runs view", "Pause, edit and resume runs", "Kill switch for one run, one agent, or all"] },
];

export const findModule = (slug: string) => MODULES.find((m) => m.slug === slug);
