# AIOS public API

Other systems (a CRM, a script, Zapier, n8n) can start your agents. Create a key in **Settings → API keys & webhooks** (administrators only). The key and the webhook secret are shown **once**: store them like passwords.

- Base address: `https://YOUR-AIOS/api/v1` (locally `http://localhost:3000/api/v1`)
- Authentication: `Authorization: Bearer aios_sk_…`
- A key can only call `/api/v1/*`. It cannot manage members, providers, settings or keys.
- A key can be limited to chosen agents. An agent outside the list answers `404`, as if it did not exist.
- Rate limit: 60 requests per minute per key (`429` with the wait in the message), and at most 5 runs in progress per key.
- Revoke a key in Settings and it stops working at once.

## List the agents the key can use

```
curl -H "Authorization: Bearer $KEY" https://YOUR-AIOS/api/v1/agents
```

## Run an agent and wait for the answer

```
curl -X POST https://YOUR-AIOS/api/v1/agents/AGENT_ID/run \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"message": "Summarise this ticket: …", "metadata": {"ticketId": 42}}'
```

Answer (`201`):

```json
{ "id": "…", "status": "completed", "agentId": "…", "output": "…", "model": "…",
  "costUsd": 0.0012, "latencyMs": 2400, "metadata": {"ticketId": 42}, "callback": null,
  "createdAt": "…", "finishedAt": "…" }
```

`status` is `completed` or `failed` (with `error`). The agent's own rules still apply: its tools, limits and approvals, the kill switch, and the hard budget stop. A run that needs a person's approval waits in the Control Center.

Runs started through the API are not saved as chats. They count toward cost and show on the Monitoring page.

## Run in the background

Add `"async": true` and the call returns `202` at once. Fetch the result later:

```
curl -H "Authorization: Bearer $KEY" https://YOUR-AIOS/api/v1/runs/RUN_ID
```

`GET /api/v1/runs?limit=20` lists this key's recent runs.

## Webhook callback

Add `"callbackUrl": "https://your-server.example/hook"` (implies async). When the run finishes, AIOS POSTs:

```json
{ "event": "run.completed", "createdAt": "…", "data": { …the run, as above… } }
```

(`run.failed` when the agent could not finish.) Headers: `X-AIOS-Event`, `X-AIOS-Timestamp` (unix seconds), `X-AIOS-Signature` = `v1=` + HMAC-SHA256 hex of `"<timestamp>.<raw body>"` with your **webhook secret** (`whsec_…`).

Verify it before trusting the request (Node):

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verify(secret, timestamp, rawBody, signature) {
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false; // too old: replay
  const expected = "v1=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}
```

Rules:
- The address must be `https` and public. Private, local and cloud-metadata addresses are refused.
- Answer with any `2xx` to confirm. Otherwise AIOS retries up to 3 more times (after 1 s, 10 s, 60 s). The outcome (`delivered` or `failed`, attempts, error) is in `callback` on the run.
- Redirects are not followed.
- The same event can arrive twice in rare cases: make your handler safe to repeat (the run `id` is stable).

For local development only, set `WEBHOOK_ALLOW_PRIVATE=true` in `apps/api/.env` to allow `http://localhost` receivers. Never set it on a server.

## Avoid duplicate runs

Send an `Idempotency-Key` header (1–100 characters). The same key from the same API key returns the run already created (`200`/`202`) instead of starting another. Use your own record id.

## Errors

| Status | Meaning |
|---|---|
| 400 | Bad input (message missing, metadata over 2 KB, unsafe `callbackUrl`) |
| 401 | Missing, wrong, expired or revoked key |
| 403 | The key tried something other than `/api/v1` |
| 404 | Agent or run not found (or not allowed for this key) |
| 409 | Agent paused or retired |
| 429 | Too many requests, or too many runs in progress |
