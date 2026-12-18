import { describe, expect, it, vi } from 'vitest';
import { createImage, pollinationsUrls } from './image-tools.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const ok = (body: Uint8Array) => new Response(body as Uint8Array<ArrayBuffer>, { status: 200 });

describe('pollinationsUrls', () => {
  it('encodes the prompt, clamps size and keeps images private', () => {
    const [url] = pollinationsUrls('a cat & dog?', { width: 5000, height: 100, seed: 7 });
    expect(url).toContain('/image/a%20cat%20%26%20dog%3F?');
    expect(url).toContain('width=1536');
    expect(url).toContain('height=256');
    expect(url).toContain('seed=7');
    expect(url).toContain('private=true');
  });
});

describe('createImage', () => {
  it('sends a configured key only to the current endpoint', async () => {
    vi.stubEnv('POLLINATIONS_API_KEY', 'test-key');
    vi.stubEnv('POLLINATIONS_MODEL', '');
    const fetchFn = vi.fn().mockResolvedValue(new Response('busy', { status: 503 }));
    await expect(createImage('a red apple', {}, fetchFn)).rejects.toThrow();
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toContain('gen.pollinations.ai');
    expect(fetchFn.mock.calls[0][0]).toContain('model=flux');
    expect(fetchFn.mock.calls[0][1].headers.Authorization).toBe('Bearer test-key');
    vi.unstubAllEnvs();
  });

  it('prefers the key saved on the Models page', async () => {
    vi.stubEnv('POLLINATIONS_API_KEY', '');
    const fetchFn = vi.fn().mockResolvedValue(ok(PNG));
    await createImage('a red apple', { apiKey: 'saved-key' }, fetchFn);
    expect(fetchFn.mock.calls[0][1].headers.Authorization).toBe('Bearer saved-key');
    vi.unstubAllEnvs();
  });

  it('returns the image and its sniffed type', async () => {
    const fetchFn = vi.fn().mockResolvedValue(ok(PNG));
    const img = await createImage('a red apple', { seed: 1 }, fetchFn);
    expect(img.mediaType).toBe('image/png');
    expect(img.service).toBe('gen.pollinations.ai');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('falls back to the older endpoint, and refuses non-images', async () => {
    const fetchFn = vi.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(ok(PNG));
    expect((await createImage('a red apple', {}, fetchFn)).service).toBe('image.pollinations.ai');

    const limited = vi.fn().mockResolvedValue(new Response('{}', { status: 402 }));
    await expect(createImage('a red apple', {}, limited)).rejects.toThrow(/free limit/);

    const bad = vi.fn().mockResolvedValue(ok(new TextEncoder().encode('<html>')));
    await expect(createImage('a red apple', {}, bad)).rejects.toThrow(/not an image/);
  });
});
