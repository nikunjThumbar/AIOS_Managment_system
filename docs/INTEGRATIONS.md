# Integrations

Admins connect outside systems on the **Integrations** page. Agents use them only if ticked in the agent's settings (up to 5 per agent).

## MCP servers (tools)
- Add the server address (Streamable HTTP). If it needs a key, add one header (for example `Authorization`). The address and header are stored encrypted and never shown again.
- **Check connection** loads the tools (first 20). Run it again after the server changes.
- Each tool becomes a tool for the agent, named `<integration>__<tool>`.
- Results are outside data: the agent is told never to follow instructions inside them.
- Only public addresses are allowed. For a trusted server on your own network or computer, set `MCP_ALLOW_PRIVATE=true` in `apps/api/.env`. Redirects are never followed.
- Try one locally: `node scripts/demo-mcp-server.mjs`, then add `http://127.0.0.1:5055/mcp`.

## Slack
Create an Incoming Webhook in Slack and add its address (`https://hooks.slack.com/services/…`). The agent gets a `send_slack` tool. **Send test message** checks it.

## Approval
"Every call needs approval" is on by default. Calls then wait in the Control Center, can be edited (Slack text), and run only after approval. An approver cannot redirect a call to a connection the agent was not given. Agents set to "approve everything" always wait. Turn approval off only for tools you trust.
