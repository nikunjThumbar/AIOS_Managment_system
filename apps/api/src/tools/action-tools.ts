import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import nodemailer from 'nodemailer';
import {
  readCapped,
  safeFetch,
  TOOL_NAMES,
  type ResearchTrace,
} from './research-tools.js';

/**
 * Tools that act on the outside world. Each tool has a risk level:
 * low runs on its own, medium runs on its own and shows in the run's steps,
 * high waits in the Control Center's approval inbox and runs only after a person approves it.
 */

export const ACTION_TOOL_NAMES = ['http_request', 'send_email'] as const;
export const ALL_TOOL_NAMES = [...TOOL_NAMES, ...ACTION_TOOL_NAMES] as const;
export type Risk = 'low' | 'medium' | 'high';

export const TOOL_RISK: Record<(typeof ALL_TOOL_NAMES)[number], Risk> = {
  web_search: 'low',
  read_page: 'low',
  wikipedia: 'low',
  create_image: 'medium', // the prompt goes to an outside service
  http_request: 'medium', // GET; other methods change data elsewhere and are high
  send_email: 'high',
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
  send_email: z.object({
    to: z.string().email().describe('Recipient email address'),
    subject: z.string().min(1).max(200),
    body: z.string().min(1).max(20_000).describe('Plain-text email body'),
  }),
};
export type ActionName = keyof typeof actionSchemas;

/** How a step needing approval is described to the approver. */
export function summarize(name: ActionName, input: Record<string, unknown>) {
  if (name === 'send_email')
    return `Send email to ${input.to}: "${input.subject}"`;
  return `${input.method ?? 'GET'} ${input.url}`;
}

export function riskOf(name: ActionName, input: Record<string, unknown>): Risk {
  if (name === 'http_request')
    return (input.method ?? 'GET') === 'GET' ? 'medium' : 'high';
  return TOOL_RISK[name];
}

export interface ActionToolContext {
  trace: ResearchTrace;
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
export async function executeAction(name: ActionName, raw: unknown) {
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
      if (riskOf(name, input) === 'high') {
        const approvalId = await ctx.requestApproval({
          tool: name,
          risk: 'high',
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
      const result = await executeAction(name, input);
      step(
        name,
        summary,
        true,
        'status' in result ? `HTTP ${result.status}` : 'done',
      );
      return result;
    } catch (e) {
      step(name, summary, false, (e as Error).message);
      return { error: (e as Error).message };
    }
  };

  if (names.includes('http_request'))
    tools.http_request = tool({
      description:
        'Call a public web API. GET runs at once. POST, PUT, PATCH and DELETE change data, so they wait for a person to approve them. ' +
        'Never put passwords or keys in the request.',
      inputSchema: actionSchemas.http_request,
      execute: (input) => run('http_request', input),
    });

  if (names.includes('send_email'))
    tools.send_email = tool({
      description:
        'Send a plain-text email. Every email waits for a person to approve it (they may edit it) before it is sent.',
      inputSchema: actionSchemas.send_email,
      execute: (input) => run('send_email', input),
    });

  return tools;
}
