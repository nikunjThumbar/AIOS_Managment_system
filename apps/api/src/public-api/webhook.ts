import { createHmac, timingSafeEqual } from 'node:crypto';
import { assertPublicUrl } from '../tools/research-tools.js';

/** Signature scheme: `v1=` + HMAC-SHA256(secret, `${timestamp}.${body}`) in hex. The receiver checks it and the timestamp (replay protection). */
export function signWebhook(secret: string, timestamp: string, body: string) {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export function verifyWebhook(
  secret: string,
  timestamp: string,
  body: string,
  signature: string,
  toleranceSec = 300,
  now = Date.now(),
) {
  if (Math.abs(now / 1000 - Number(timestamp)) > toleranceSec) return false;
  const a = Buffer.from(signWebhook(secret, timestamp, body));
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Waits between attempts, in ms. Override with WEBHOOK_RETRY_MS="1000,10000,60000" (tests use "0,0"). */
const retryDelays = () =>
  (process.env.WEBHOOK_RETRY_MS ?? '1000,10000,60000')
    .split(',')
    .map((n) => Math.max(0, Number(n) || 0));

/** Webhook targets must be public internet addresses. `WEBHOOK_ALLOW_PRIVATE=true` lifts that for local development only. */
export async function checkCallbackUrl(raw: string) {
  if (process.env.WEBHOOK_ALLOW_PRIVATE === 'true') {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:')
      throw new Error('Only http and https addresses can receive webhooks');
    return u;
  }
  const u = await assertPublicUrl(raw);
  if (u.protocol !== 'https:')
    throw new Error('Webhook addresses must use https');
  return u;
}

export interface Delivery {
  ok: boolean;
  attempts: number;
  error?: string;
}

/** POSTs the event, retrying with growing waits. Redirects are not followed, 2xx means delivered. */
export async function deliverWebhook(
  url: string,
  secret: string,
  event: string,
  payload: unknown,
): Promise<Delivery> {
  const delays = retryDelays();
  let error = '';
  for (let attempt = 1; attempt <= delays.length + 1; attempt++) {
    try {
      await checkCallbackUrl(url); // checked on every attempt, so a changed DNS answer cannot reach a private address
      const body = JSON.stringify({
        event,
        createdAt: new Date().toISOString(),
        data: payload,
      });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const res = await fetch(url, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'AIOS-Webhook/1',
          'X-AIOS-Event': event,
          'X-AIOS-Timestamp': timestamp,
          'X-AIOS-Signature': signWebhook(secret, timestamp, body),
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status >= 200 && res.status < 300)
        return { ok: true, attempts: attempt };
      error = `The receiver answered ${res.status}`;
    } catch (e) {
      error = (e as Error).message.slice(0, 200);
    }
    if (attempt <= delays.length && delays[attempt - 1] > 0)
      await new Promise((r) => setTimeout(r, delays[attempt - 1]));
  }
  return { ok: false, attempts: delays.length + 1, error };
}
