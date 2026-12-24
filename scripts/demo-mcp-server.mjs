// A tiny MCP server to try the Integrations page locally. Run: node scripts/demo-mcp-server.mjs
// Address to enter in AIOS: http://127.0.0.1:5055/mcp   (no header needed)
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const build = () => {
  const s = new McpServer({ name: "demo-tools", version: "1.0.0" });
  s.registerTool("get_time", { description: "Returns the current date and time on this computer" }, async () => ({ content: [{ type: "text", text: new Date().toString() }] }));
  s.registerTool("add_numbers", { description: "Adds two numbers", inputSchema: { a: z.number(), b: z.number() } }, async ({ a, b }) => ({ content: [{ type: "text", text: String(a + b) }] }));
  return s;
};

createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const mcp = build();
    res.on("close", () => void transport.close().then(() => mcp.close()));
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  });
}).listen(5055, "127.0.0.1", () => console.log("Demo MCP server on http://127.0.0.1:5055/mcp"));
