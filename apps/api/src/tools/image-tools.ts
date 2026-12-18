import { MAX_IMAGE_BYTES, sniffImageType } from '../attachments/attachments.js';

/**
 * Image creation through Pollinations.ai. The prompt is sent to Pollinations, an outside service,
 * so only agents given the create_image tool use it.
 * Without a key it is free but limited (about 1 image every 45 seconds, 768px, watermark).
 * A free account key (enter.pollinations.ai) lifts the limits. It comes from a Pollinations provider on
 * the Models page (stored encrypted), or from POLLINATIONS_API_KEY in .env. With a key the model is
 * POLLINATIONS_MODEL, or flux by default.
 */

const ENDPOINTS = [
  (p: string) => `https://gen.pollinations.ai/image/${p}`,
  (p: string) => `https://image.pollinations.ai/prompt/${p}`,
];
const TIMEOUT_MS = 120_000;
export const MAX_PROMPT_CHARS = 1_500;

export interface CreateImageOptions {
  width?: number;
  height?: number;
  seed?: number;
  /** Pollinations key; defaults to POLLINATIONS_API_KEY. */
  apiKey?: string;
}

export interface CreatedImage {
  data: Uint8Array;
  mediaType: string;
  width: number;
  height: number;
  seed: number;
  service: string;
}

const clampSize = (n: number | undefined) => Math.min(1536, Math.max(256, Math.round((n ?? 1024) / 64) * 64));

const keyOf = (opts: CreateImageOptions) => opts.apiKey || process.env.POLLINATIONS_API_KEY || undefined;

export function pollinationsUrls(prompt: string, opts: CreateImageOptions = {}) {
  const key = keyOf(opts);
  const params = new URLSearchParams({
    width: String(clampSize(opts.width)),
    height: String(clampSize(opts.height)),
    seed: String(opts.seed ?? 0),
    nologo: 'true',
    // Keep generated images out of Pollinations' public feed.
    private: 'true',
  });
  // Choosing a model needs a key on the current endpoint.
  if (key) params.set('model', process.env.POLLINATIONS_MODEL || 'flux');
  const p = encodeURIComponent(prompt.trim().slice(0, MAX_PROMPT_CHARS));
  // With a key only the current endpoint is used: the key is not sent to the older one.
  return (key ? ENDPOINTS.slice(0, 1) : ENDPOINTS).map((e) => `${e(p)}?${params}`);
}

/** Creates one image. Tries the current endpoint, then the older one. Checks the bytes really are an image. */
export async function createImage(prompt: string, opts: CreateImageOptions = {}, fetchFn: typeof fetch = fetch): Promise<CreatedImage> {
  if (prompt.trim().length < 3) throw new Error('Describe the image in a few words');
  const seed = opts.seed ?? Math.floor(Math.random() * 1_000_000_000);
  const key = keyOf(opts);
  const errors: string[] = [];
  let limited = false;
  for (const url of pollinationsUrls(prompt, { ...opts, seed })) {
    try {
      const res = await fetchFn(url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: 'image/*', ...(key && { Authorization: `Bearer ${key}` }) },
      });
      if (res.status === 401 && key) throw new Error('the Pollinations key was refused; check it on the Models page');
      if (res.status === 402 || res.status === 429) {
        limited = true;
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = new Uint8Array(await res.arrayBuffer());
      if (data.length > MAX_IMAGE_BYTES) throw new Error('image too large');
      const mediaType = sniffImageType(data);
      if (!mediaType) throw new Error('response was not an image');
      return { data, mediaType, width: clampSize(opts.width), height: clampSize(opts.height), seed, service: new URL(url).host };
    } catch (e) {
      errors.push(`${new URL(url).host}: ${(e as Error).message}`);
    }
  }
  if (limited)
    throw new Error(
      'Pollinations free limit reached (about 1 image every 45 seconds without a key). Wait a minute and try again, ' +
        'or add a free Pollinations key (Models page → add a Pollinations provider).',
    );
  throw new Error(`Image service failed (${errors.join('; ')})`);
}
