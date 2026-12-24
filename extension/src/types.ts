/** The parts of the AIOS API the extension uses. */

export interface Me {
  user: { id: string; name: string; email: string };
  organization: { id: string; name: string };
  role: 'VIEWER' | 'REVIEWER' | 'OPERATOR' | 'ADMIN' | 'OWNER';
}

export interface Agent {
  id: string;
  name: string;
  role: string;
  description: string | null;
  status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'RETIRED';
}

export interface Source {
  url: string;
  title?: string;
}

export interface ToolStep {
  tool: string;
  input: string;
  ok: boolean;
  detail?: string;
}

export interface CallMeta {
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  costUsd: number;
  sources?: Source[];
  steps?: ToolStep[];
  images?: string[];
  fallbacks?: string[];
}

export interface RunResult {
  text: string;
  conversationId: string;
  images: string[];
  meta: CallMeta;
  agentName: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  meta?: CallMeta | null;
  attachments?: string[] | null;
}

export interface Conversation {
  id: string;
  title: string;
  agentId: string;
  messages: ChatMessage[];
}

export type TaskStatus = 'ROUTING' | 'RUNNING' | 'DONE' | 'FAILED';

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  priority: string;
  agent: { id: string; name: string } | null;
  answeredBy: string | null;
  result: string | null;
  error: string | null;
  conversationId: string | null;
  createdAt: string;
}

export interface Approval {
  id: string;
  agentId: string;
  agentName: string;
  tool: string;
  risk: 'low' | 'medium' | 'high';
  summary: string;
  input: Record<string, unknown>;
  status: 'PENDING' | 'RUNNING' | 'REJECTED' | 'DONE' | 'FAILED';
  result: unknown;
  error: string | null;
  createdAt: string;
}

export interface ControlStatus {
  halted: boolean;
  pendingApprovals: number;
  runs: { id: string; agentName: string; activity: string }[];
}
