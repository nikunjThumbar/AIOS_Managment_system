import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

/** A small real MCP server for tests. It needs the header `x-api-key: secret-key` and offers echo, add and fail. */
export async function startMcpServer(): Promise<{
  url: string;
  calls: { tool: string; args: unknown }[];
  close(): Promise<void>;
}> {
  const calls: { tool: string; args: unknown }[] = [];
  const build = () => {
    const s = new McpServer({ name: 'test-tools', version: '1.0.0' });
    s.registerTool(
      'echo',
      {
        description: 'Repeats the text back',
        inputSchema: { text: z.string() },
      },
      async ({ text }) => {
        calls.push({ tool: 'echo', args: { text } });
        return { content: [{ type: 'text' as const, text: `echo: ${text}` }] };
      },
    );
    s.registerTool(
      'add',
      {
        description: 'Adds two numbers',
        inputSchema: { a: z.number(), b: z.number() },
      },
      async ({ a, b }) => {
        calls.push({ tool: 'add', args: { a, b } });
        return { content: [{ type: 'text' as const, text: String(a + b) }] };
      },
    );
    s.registerTool(
      'fail',
      { description: 'Always fails', inputSchema: {} },
      async () => ({
        isError: true,
        content: [{ type: 'text' as const, text: 'the tool broke' }],
      }),
    );
    return s;
  };
  const server: Server = createServer((req, res) => {
    if (req.headers['x-api-key'] !== 'secret-key') {
      res
        .writeHead(401, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = chunks.length
        ? JSON.parse(Buffer.concat(chunks).toString())
        : undefined;
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });
      const mcp = build();
      res.on('close', () => void transport.close().then(() => mcp.close()));
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    calls,
    close: () => new Promise((r) => server.close(() => r())),
  };
}
