import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import nodemailer from 'nodemailer';
import {
  readCapped,
  safeFetch,
  TOOL_NAMES,
  type ResearchTrace,
} from './research-tools.js';
import { readFromFolder, runQuery, type ResolvedSource } from './data-tools.js';
import { KNOWLEDGE_TOOL_NAMES } from './knowledge-tools.js';

/**
 * Tools that act on the outside world or read company data. Each tool has a risk level:
 * low runs on its own, medium runs on its own and shows in the run's steps,
 * high waits in the Control Center's approval inbox and runs only after a person approves it.
 * An agent's policy can narrow this (allowed recipients and hosts) or tighten it (approve everything).
 */

export const ACTION_TOOL_NAMES = [
  'http_request',
  'send_email',
  'database_query',
  'read_file',
] as const;
export const ALL_TOOL_NAMES = [
  ...TOOL_NAMES,
  ...ACTION_TOOL_NAMES,
  ...KNOWLEDGE_TOOL_NAMES,
] as const;
export type Risk = 'low' | 'medium' | 'high';

export const TOOL_RISK: Record<
  (typeof ALL_TOOL_NAMES)[number] | 'mcp_call' | 'send_slack',
  Risk
> = {
  mcp_call: 'high', // a tool on a connected system (MCP server): unknown effect
  send_slack: 'high', // posts to a Slack channel
  web_search: 'low',
  read_page: 'low',
  wikipedia: 'low',
  create_image: 'medium', // the prompt goes to an outside service
  http_request: 'medium', // GET; other methods change data elsewhere and are high
  database_query: 'medium', // read-only
  read_file: 'medium', // read-only
  send_email: 'high',
  search_knowledge: 'low', // reads only the collections the agent was given
  recall_memory: 'low',
  remember: 'medium', // saves a short note that people review
};

export const actionSchemas = {
  http_request: z.object({
    method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
    url: z.string().url().describe('Full public http(s) URL'),
    headers: z
      .record(z.string(), z.string())
      .optional()
      .describe('Extra request headers'),
    body: z
      .string()
      .max(20_000)
      .optional()
      .describe('Request body, usually JSON text'),
  }),
  mcp_call: z.object({
    server: z.string().min(1).max(60),
    tool: z.string().min(1).max(100),
    arguments: z.record(z.string(), z.unknown()).default({}),
  }),
  send_slack: z.object({
    integration: z.string().min(1).max(60),
    text: z.string().min(1).max(3_000),
  }),
  send_email: z.object({
    to: z.string().email().describe('Recipient email address'),
    subject: z.string().min(1).max(200),
    body: z.string().min(1).max(20_000).describe('Plain-text email body'),
  }),
  database_query: z.object({
    source: z.string().min(1).describe('Name of the data source (database)'),
    sql: z
      .string()
      .min(1)
      .max(4_000)
      .describe('One read-only SELECT statement'),
  }),
  read_file: z.object({
    source: z.string().min(1).describe('Name of the data source (folder)'),
    path: z
      .string()
      .max(500)
      .default('.')
      .describe(
        'File or folder inside the source, e.g. "docs/pricing.md"; "." lists the top folder',
      ),
  }),
};
export type ActionName = keyof typeof actionSchemas;

/** What an agent may do, set per agent version. */
export interface ActionPolicy {
  /** send_email only to these domains; empty = any. */
  allowedEmailDomains: string[];
  /** http_request only to these hosts and their subdomains; empty = any public host. */
  allowedApiHosts: string[];
  /** Reads (API GET, database, files) wait for approval too. */
  approveAll: boolean;
}

export const NO_POLICY: ActionPolicy = {
  allowedEmailDomains: [],
  allowedApiHosts: [],
  approveAll: false,
};

/** The policy stored on an agent version. */
export const policyOf = (
  v:
    | {
        allowedEmailDomains?: unknown;
        allowedApiHosts?: unknown;
        approveAllActions?: boolean | null;
      }
    | null
    | undefined,
): ActionPolicy => ({
  allowedEmailDomains: asStrings(v?.allowedEmailDomains),
  allowedApiHosts: asStrings(v?.allowedApiHosts),
  approveAll: !!v?.approveAllActions,
});

export const idsOf = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

export const asStrings = (v: unknown) =>
  Array.isArray(v)
    ? v
        .filter((x): x is string => typeof x === 'string' && !!x.trim())
        .map((x) => x.trim().toLowerCase())
    : [];

/** Throws a message the agent can read when the policy forbids this request. */
export function checkPolicy(
  name: ActionName,
  input: Record<string, unknown>,
  policy: ActionPolicy,
) {
  if (name === 'send_email' && policy.allowedEmailDomains.length) {
    const domain = String(input.to ?? '')
      .split('@')
      .pop()!
      .toLowerCase();
    if (!policy.allowedEmailDomains.includes(domain))
      throw new Error(
        `Policy: this agent may only email these domains: ${policy.allowedEmailDomains.join(', ')}`,
      );
  }
  if (name === 'http_request' && policy.allowedApiHosts.length) {
    let host = '';
    try {
      host = new URL(String(input.url)).hostname.toLowerCase();
    } catch {
      /* the schema rejects bad URLs before this point */
    }
    if (
      !policy.allowedApiHosts.some((h) => host === h || host.endsWith(`.${h}`))
    )
      throw new Error(
        `Policy: this agent may only call these hosts: ${policy.allowedApiHosts.join(', ')}`,
      );
  }
}

/** How a step needing approval is described to the approver. */
export function summarize(name: ActionName, input: Record<string, unknown>) {
  if (name === 'mcp_call')
    return `Use ${input.tool} on ${input.server}: ${JSON.stringify(input.arguments ?? {}).slice(0, 140)}`;
  if (name === 'send_slack')
    return `Post to Slack (${input.integration}): ${String(input.text).replace(/\s+/g, ' ').slice(0, 140)}`;
  if (name === 'send_email')
    return `Send email to ${input.to}: "${input.subject}"`;
  if (name === 'database_query')
    return `Query ${input.source}: ${String(input.sql).replace(/\s+/g, ' ').slice(0, 140)}`;
  if (name === 'read_file')
    return `Read ${input.source}/${input.path === '.' || !input.path ? '' : input.path}`;
  return `${input.method ?? 'GET'} ${input.url}`;
}

export function riskOf(
  name: ActionName,
  input: Record<string, unknown>,
  approveAll = false,
): Risk {
  if (name === 'http_request' && (input.method ?? 'GET') !== 'GET')
    return 'high';
  const base = TOOL_RISK[name];
  return approveAll && base === 'medium' ? 'high' : base;
}

export interface SourceInfo {
  name: string;
  type: string;
  description?: string | null;
}

export interface ActionToolContext {
  trace: ResearchTrace;
  policy: ActionPolicy;
  /** The data sources this agent may read (names shown to the model). */
  sources: SourceInfo[];
  resolveSource(name: string): Promise<ResolvedSource>;
  /** Files an approval request and returns its id. */
  requestApproval(req: {
    tool: ActionName;
    risk: Risk;
    input: Record<string, unknown>;
    summary: string;
  }): Promise<string>;
}

const HEADER_BLOCKLIST =
  /^(host|cookie|authorization|proxy-authorization|x-forwarded-for)$/i;

/** Carries out an action. Called directly for medium risk, and by the approval inbox after a person approves. */
export interface IntegrationRunner {
  callMcp(
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<unknown>;
  postSlack(integration: string, text: string): Promise<unknown>;
}

export async function executeAction(
  name: ActionName,
  raw: unknown,
  resolveSource: (name: string) => Promise<ResolvedSource>,
  integrations?: IntegrationRunner,
) {
  if (name === 'mcp_call' || name === 'send_slack') {
    if (!integrations) throw new Error('Integrations are not available here');
    if (name === 'mcp_call') {
      const input = actionSchemas.mcp_call.parse(raw);
      return integrations.callMcp(input.server, input.tool, input.arguments);
    }
    const input = actionSchemas.send_slack.parse(raw);
    return integrations.postSlack(input.integration, input.text);
  }
  if (name === 'database_query') {
    const input = actionSchemas.database_query.parse(raw);
    return runQuery(await resolveSource(input.source), input.sql);
  }
  if (name === 'read_file') {
    const input = actionSchemas.read_file.parse(raw);
    return readFromFolder(await resolveSource(input.source), input.path);
  }

  if (name === 'http_request') {
    const input = actionSchemas.http_request.parse(raw);
    const headers = Object.fromEntries(
      Object.entries(input.headers ?? {}).filter(
        ([k]) => !HEADER_BLOCKLIST.test(k),
      ),
    );
    if (
      input.body &&
      !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')
    )
      headers['Content-Type'] = 'application/json';
    const { res, finalUrl } = await safeFetch(input.url, {
      method: input.method,
      headers: {
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.5',
        ...headers,
      },
      body: input.method === 'GET' ? undefined : input.body,
    });
    const text = await readCapped(res);
    return {
      status: res.status,
      url: finalUrl,
      contentType: res.headers.get('content-type'),
      body: text.slice(0, 6_000),
    };
  }

  const input = actionSchemas.send_email.parse(raw);
  const smtp = process.env.SMTP_URL;
  if (!smtp)
    throw new Error(
      'No email server is set up, so nothing was sent. Add SMTP_URL and SMTP_FROM to apps/api/.env.',
    );
  const info = await nodemailer.createTransport(smtp).sendMail({
    from: process.env.SMTP_FROM || 'AIOS <no-reply@localhost>',
    to: input.to,
    subject: input.subject,
    text: input.body,
  });
  return { sent: true, messageId: info.messageId, to: input.to };
}

const stepDetail = (r: unknown) => {
  const o = r as Record<string, unknown>;
  if (typeof o.status === 'number') return `HTTP ${o.status}`;
  if (Array.isArray(o.rows)) return `${o.rows.length} row(s)`;
  if (o.type === 'folder') return `${(o.entries as unknown[]).length} entries`;
  if (o.type === 'file') return `${o.size} bytes`;
  return 'done';
};

export function buildActionTools(
  names: string[],
  ctx: ActionToolContext,
): ToolSet {
  const tools: ToolSet = {};
  const step = (tool: string, input: string, ok: boolean, detail: string) =>
    ctx.trace.steps.push({ tool, input, ok, detail });

  const run = async (name: ActionName, input: Record<string, unknown>) => {
    const summary = summarize(name, input);
    try {
      checkPolicy(name, input, ctx.policy);
      const risk = riskOf(name, input, ctx.policy.approveAll);
      if (risk === 'high') {
        const approvalId = await ctx.requestApproval({
          tool: name,
          risk,
          input,
          summary,
        });
        step(name, summary, true, 'waiting for approval');
        return {
          status: 'waiting_for_approval',
          approvalId,
          message:
            'Not done yet. A person must approve this in the Control Center; AIOS carries it out after approval. Tell the user it is waiting for approval.',
        };
      }
      const result = await executeAction(name, input, ctx.resolveSource);
      step(name, summary, true, stepDetail(result));
      return result;
    } catch (e) {
      step(name, summary, false, (e as Error).message);
      return { error: (e as Error).message };
    }
  };

  const sourceList = (type: (s: SourceInfo) => boolean) =>
    ctx.sources
      .filter(type)
      .map((s) => `"${s.name}"${s.description ? ` (${s.description})` : ''}`)
      .join(', ');
  const databases = sourceList((s) => s.type !== 'folder');
  const folders = sourceList((s) => s.type === 'folder');

  if (names.includes('http_request'))
    tools.http_request = tool({
      description:
        'Call a public web API. GET runs at once. POST, PUT, PATCH and DELETE change data, so they wait for a person to approve them. ' +
        `Never put passwords or keys in the request.${ctx.policy.allowedApiHosts.length ? ` Allowed hosts: ${ctx.policy.allowedApiHosts.join(', ')}.` : ''}`,
      inputSchema: actionSchemas.http_request,
      execute: (input) => run('http_request', input),
    });

  if (names.includes('send_email'))
    tools.send_email = tool({
      description:
        'Send a plain-text email. Every email waits for a person to approve it (they may edit it) before it is sent.' +
        (ctx.policy.allowedEmailDomains.length
          ? ` Allowed recipient domains: ${ctx.policy.allowedEmailDomains.join(', ')}.`
          : ''),
      inputSchema: actionSchemas.send_email,
      execute: (input) => run('send_email', input),
    });

  if (names.includes('database_query') && databases)
    tools.database_query = tool({
      description:
        `Run one read-only SELECT query on a company database and get up to 100 rows. Available databases: ${databases}. ` +
        "Look at the table structure first when you are unsure (for SQLite: SELECT name, sql FROM sqlite_master WHERE type = 'table').",
      inputSchema: actionSchemas.database_query,
      execute: (input) => run('database_query', input),
    });

  if (names.includes('read_file') && folders)
    tools.read_file = tool({
      description: `List a folder or read one text file (up to about 12,000 characters) from a company folder. Available folders: ${folders}.`,
      inputSchema: actionSchemas.read_file,
      execute: (input) => run('read_file', input),
    });

  return tools;
}
