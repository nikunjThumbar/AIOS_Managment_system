import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { decrypt, encrypt } from '../common/crypto.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { assertPublicUrl } from '../tools/research-tools.js';

export const MAX_TOOLS_PER_SERVER = 20;
const CALL_TIMEOUT_MS = 30_000;
const MAX_RESULT_CHARS = 8_000;
const SLACK_HOST = 'hooks.slack.com';

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** MCP servers may be on the company network when `MCP_ALLOW_PRIVATE=true` (development or a trusted office server). */
async function checkMcpUrl(raw: string) {
  if (process.env.MCP_ALLOW_PRIVATE === 'true') {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
      throw new Error('Only http and https addresses are supported');
    return u;
  }
  return assertPublicUrl(raw);
}

export function checkSlackUrl(raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new BadRequestException('That is not a web address');
  }
  if (
    u.protocol !== 'https:' ||
    u.hostname !== SLACK_HOST ||
    !u.pathname.startsWith('/services/')
  )
    throw new BadRequestException(
      `A Slack webhook address looks like https://${SLACK_HOST}/services/…`,
    );
  return u.toString();
}

/** Tool names must be safe for every model: letters, digits, _ and -, 64 characters at most. */
export const toolName = (server: string, tool: string) =>
  `${server}__${tool}`
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .slice(0, 64);

type Row = NonNullable<
  Awaited<ReturnType<PrismaService['integration']['findFirst']>>
>;

@Injectable()
export class IntegrationService {
  constructor(private readonly db: PrismaService) {}

  /** What the web app may see: never the secret itself. */
  view(i: Row) {
    return {
      id: i.id,
      type: i.type,
      name: i.name,
      url: i.type === 'mcp' ? i.url : `https://${SLACK_HOST}/services/…`,
      hasSecret: !!i.secretEnc,
      enabled: i.enabled,
      requireApproval: i.requireApproval,
      tools: Array.isArray(i.toolsCache)
        ? (i.toolsCache as unknown as McpToolInfo[]).map((t) => ({
            name: t.name,
            description: t.description,
          }))
        : [],
      lastCheckedAt: i.lastCheckedAt,
      lastError: i.lastError,
      createdAt: i.createdAt,
    };
  }

  list(organizationId: string) {
    return this.db.integration.findMany({
      where: { organizationId },
      orderBy: { name: 'asc' },
    });
  }

  async get(organizationId: string, id: string) {
    const i = await this.db.integration.findFirst({
      where: { id, organizationId },
    });
    if (!i) throw new NotFoundException('Integration not found');
    return i;
  }

  async create(
    organizationId: string,
    userId: string,
    input: {
      type: 'mcp' | 'slack';
      name: string;
      url: string;
      headers?: Record<string, string>;
      requireApproval?: boolean;
    },
  ) {
    let url: string | null = null;
    let secret: string;
    if (input.type === 'slack') {
      secret = JSON.stringify({ webhook: checkSlackUrl(input.url) });
    } else {
      try {
        url = (await checkMcpUrl(input.url)).toString();
      } catch (e) {
        throw new BadRequestException(
          `That address is not allowed: ${(e as Error).message}`,
        );
      }
      secret = JSON.stringify({ headers: input.headers ?? {} });
    }
    try {
      return await this.db.integration.create({
        data: {
          organizationId,
          createdById: userId,
          type: input.type,
          name: input.name,
          url,
          secretEnc: encrypt(secret),
          requireApproval: input.requireApproval ?? true,
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002')
        throw new ConflictException(
          'An integration with that name already exists',
        );
      throw e;
    }
  }

  async update(
    organizationId: string,
    id: string,
    patch: {
      name?: string;
      enabled?: boolean;
      requireApproval?: boolean;
      url?: string;
      headers?: Record<string, string>;
    },
  ) {
    const i = await this.get(organizationId, id);
    const data: Record<string, unknown> = {
      name: patch.name,
      enabled: patch.enabled,
      requireApproval: patch.requireApproval,
    };
    if (patch.url !== undefined || patch.headers !== undefined) {
      const old = JSON.parse(decrypt(i.secretEnc!)) as {
        headers?: Record<string, string>;
        webhook?: string;
      };
      if (i.type === 'slack') {
        if (patch.url)
          data.secretEnc = encrypt(
            JSON.stringify({ webhook: checkSlackUrl(patch.url) }),
          );
      } else {
        if (patch.url) {
          try {
            data.url = (await checkMcpUrl(patch.url)).toString();
          } catch (e) {
            throw new BadRequestException(
              `That address is not allowed: ${(e as Error).message}`,
            );
          }
        }
        if (patch.headers !== undefined)
          data.secretEnc = encrypt(JSON.stringify({ headers: patch.headers }));
        else if (patch.url)
          data.secretEnc = encrypt(
            JSON.stringify({ headers: old.headers ?? {} }),
          );
        data.toolsCache = null; // the tools must be checked again on the new server
      }
    }
    try {
      return await this.db.integration.update({ where: { id }, data });
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002')
        throw new ConflictException(
          'An integration with that name already exists',
        );
      throw e;
    }
  }

  async remove(organizationId: string, id: string) {
    const i = await this.get(organizationId, id);
    await this.db.integration.delete({ where: { id } });
    return i;
  }

  // ---------- MCP ----------

  private async connect(i: Row) {
    const secret = JSON.parse(decrypt(i.secretEnc!)) as {
      headers?: Record<string, string>;
    };
    const url = await checkMcpUrl(i.url!);
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: secret.headers ?? {}, redirect: 'error' },
      // Every request is checked again, and redirects are never followed.
      fetch: async (input, init) => {
        await checkMcpUrl(String(input instanceof Request ? input.url : input));
        return fetch(input, {
          ...init,
          redirect: 'error',
          signal: init?.signal ?? AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
      },
    });
    const client = new Client({ name: 'aios', version: '1.0.0' });
    await Promise.race([
      client.connect(transport),
      new Promise<never>((_, rej) =>
        setTimeout(
          () => rej(new Error('The server did not answer in time')),
          CALL_TIMEOUT_MS,
        ),
      ),
    ]);
    return client;
  }

  /** Connects, reads the tool list, remembers it. Returns the tools or throws a readable error. */
  async check(organizationId: string, id: string) {
    const i = await this.get(organizationId, id);
    if (i.type !== 'mcp')
      throw new BadRequestException('Only MCP servers have tools to check');
    let client: Client | undefined;
    try {
      client = await this.connect(i);
      const listed = await client.listTools();
      const tools: McpToolInfo[] = listed.tools
        .slice(0, MAX_TOOLS_PER_SERVER)
        .map((t) => ({
          name: t.name,
          description: (t.description ?? '').slice(0, 400),
          inputSchema: t.inputSchema as Record<string, unknown>,
        }));
      await this.db.integration.update({
        where: { id },
        data: {
          toolsCache: tools as object[],
          lastCheckedAt: new Date(),
          lastError: null,
        },
      });
      return {
        ok: true as const,
        tools: tools.map((t) => ({ name: t.name, description: t.description })),
        truncated: listed.tools.length > MAX_TOOLS_PER_SERVER,
      };
    } catch (e) {
      const message = (e as Error).message.slice(0, 300);
      await this.db.integration.update({
        where: { id },
        data: { lastCheckedAt: new Date(), lastError: message },
      });
      return { ok: false as const, error: message };
    } finally {
      await client?.close().catch(() => {});
    }
  }

  /** The enabled integrations an agent was given, with the MCP tools they offer. */
  async forAgent(organizationId: string, ids: string[]) {
    if (!ids.length) return [];
    const rows = await this.db.integration.findMany({
      where: { organizationId, id: { in: ids }, enabled: true },
      orderBy: { name: 'asc' },
    });
    return rows.map((i) => ({
      id: i.id,
      type: i.type as 'mcp' | 'slack',
      name: i.name,
      requireApproval: i.requireApproval,
      tools: Array.isArray(i.toolsCache)
        ? (i.toolsCache as unknown as McpToolInfo[])
        : [],
    }));
  }

  /** Calls one MCP tool. Called directly when no approval is needed, or after a person approved. */
  async callMcp(
    organizationId: string,
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ) {
    const i = await this.db.integration.findFirst({
      where: { organizationId, name: server, type: 'mcp', enabled: true },
    });
    if (!i) throw new Error(`The integration "${server}" is not available`);
    let client: Client | undefined;
    try {
      client = await this.connect(i);
      const res = await client.callTool(
        { name: tool, arguments: args },
        undefined,
        { timeout: CALL_TIMEOUT_MS },
      );
      const text = (Array.isArray(res.content) ? res.content : [])
        .map((c) =>
          c.type === 'text' ? c.text : `[${c.type} content not shown]`,
        )
        .join('\n')
        .slice(0, MAX_RESULT_CHARS);
      if (res.isError) throw new Error(text || 'The tool reported an error');
      return { server, tool, result: text };
    } finally {
      await client?.close().catch(() => {});
    }
  }

  // ---------- Slack ----------

  async postSlack(organizationId: string, name: string, text: string) {
    const i = await this.db.integration.findFirst({
      where: { organizationId, name, type: 'slack', enabled: true },
    });
    if (!i) throw new Error(`The Slack integration "${name}" is not available`);
    const { webhook } = JSON.parse(decrypt(i.secretEnc!)) as {
      webhook: string;
    };
    const url = checkSlackUrl(webhook);
    const res = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text.slice(0, 3_000) }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.text()).slice(0, 200);
    if (!res.ok) throw new Error(`Slack answered ${res.status}: ${body}`);
    return { sent: true, integration: name };
  }
}
