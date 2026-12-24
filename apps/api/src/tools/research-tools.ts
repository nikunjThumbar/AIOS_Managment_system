import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { tool, type ToolSet } from 'ai';
import { z } from 'zod';
import { createImage } from './image-tools.js';

/**
 * Free research tools agents can call: web search, page reading and Wikipedia.
 * They run inside AIOS, so they work with any model that supports tool calling.
 */

export const TOOL_NAMES = ['web_search', 'read_page', 'wikipedia', 'create_image'] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

const UA = 'AIOS-Research/0.1 (+https://github.com/; automated research tool)';
const MAX_PAGE_BYTES = 1_500_000;
const MAX_PAGE_CHARS = 8_000;
const MAX_CREATED_IMAGES = 4;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

// ---------- Network safety: agents choose URLs, so block private and internal addresses ----------

function isPrivateAddress(ip: string): boolean {
  if (ip.includes(':')) {
    const v6 = ip.toLowerCase();
    if (v6 === '::1' || v6 === '::') return true;
    if (v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80')) return true;
    const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateAddress(mapped[1]) : false;
  }
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export async function assertPublicUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https pages can be read');
  if (url.username || url.password) throw new Error('URLs with credentials are not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))
    throw new Error('Local and internal addresses are not allowed');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addresses.some((a) => isPrivateAddress(a.address))) throw new Error('Private network addresses are not allowed');
  return url;
}

/** Fetch with redirects checked hop by hop, a timeout, and a size cap. */
export async function safeFetch(raw: string, init: RequestInit = {}) {
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const url = await assertPublicUrl(current);
    const res = await fetch(url, {
      ...init,
      redirect: 'manual',
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', ...init.headers },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location')!, url).toString();
      continue;
    }
    return { res, finalUrl: url.toString() };
  }
  throw new Error('Too many redirects');
}

export async function readCapped(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_PAGE_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, MAX_PAGE_BYTES));
}

const decodeEntities = (s: string) =>
  s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

/** Main readable text of an HTML page (no scripts, styles, menus or footers). */
export function htmlToText(html: string) {
  const title = decodeEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '');
  const main = html.match(/<(article|main)[\s>][\s\S]*?<\/\1>/i)?.[0] ?? html;
  const text = decodeEntities(
    main
      .replace(/<(script|style|noscript|svg|nav|footer|header|form|aside)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  return { title, text };
}

// ---------- Search backends: keyed APIs first (reliable), then free fallbacks ----------

async function tavily(query: string, key: string): Promise<SearchResult[]> {
  const res = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: 6 }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}`);
  const data = (await res.json()) as { results: { title: string; url: string; content: string }[] };
  return data.results.map((r) => ({ title: r.title, url: r.url, snippet: r.content.slice(0, 300) }));
}

async function brave(query: string, key: string): Promise<SearchResult[]> {
  const res = await fetch(`https://api.search.brave.com/res/v1/web/search?count=6&q=${encodeURIComponent(query)}`, {
    headers: { Accept: 'application/json', 'X-Subscription-Token': key },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Brave ${res.status}`);
  const data = (await res.json()) as { web?: { results: { title: string; url: string; description: string }[] } };
  return (data.web?.results ?? []).map((r) => ({ title: r.title, url: r.url, snippet: htmlToText(r.description).text }));
}

async function duckDuckGo(query: string): Promise<SearchResult[]> {
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ q: query }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status !== 200) throw new Error(`DuckDuckGo ${res.status}`);
  const html = await res.text();
  const results: SearchResult[] = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  for (const m of html.matchAll(re)) {
    let href = decodeEntities(m[1]);
    const uddg = href.match(/[?&]uddg=([^&]+)/);
    if (uddg) href = decodeURIComponent(uddg[1]);
    if (href.startsWith('//')) href = `https:${href}`;
    if (!/^https?:/.test(href) || href.includes('duckduckgo.com/y.js')) continue; // skip ads
    results.push({ title: htmlToText(m[2]).text, url: href, snippet: htmlToText(m[3]).text });
    if (results.length >= 6) break;
  }
  if (!results.length) throw new Error('DuckDuckGo returned no results (it may be blocking automated searches)');
  return results;
}

async function wikipediaSearch(query: string, limit = 3) {
  const api = 'https://en.wikipedia.org/w/api.php';
  const s = await fetch(`${api}?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(15_000),
  });
  if (!s.ok) throw new Error(`Wikipedia ${s.status}`);
  const hits = ((await s.json()) as { query: { search: { title: string; snippet: string }[] } }).query.search;
  return hits.map((h) => ({
    title: h.title,
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(h.title.replace(/ /g, '_'))}`,
    snippet: htmlToText(h.snippet).text,
  }));
}

/** Current news from Bing News RSS (free, no key). Links point straight at the articles. */
async function bingNews(query: string): Promise<SearchResult[]> {
  const res = await fetch(`https://www.bing.com/news/search?format=rss&q=${encodeURIComponent(query)}`, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Bing News ${res.status}`);
  const xml = await res.text();
  const field = (item: string, tag: string) =>
    decodeEntities(item.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))?.[1]?.replace(/^<!\[CDATA\[|\]\]>$/g, '') ?? '');
  const results: SearchResult[] = [];
  for (const [item] of xml.matchAll(/<item>[\s\S]*?<\/item>/g)) {
    let url = field(item, 'link');
    const direct = url.match(/[?&]url=([^&]+)/);
    if (direct) url = decodeURIComponent(direct[1]);
    if (!/^https?:/.test(url)) continue;
    const date = field(item, 'pubDate');
    results.push({
      title: htmlToText(field(item, 'title')).text,
      url,
      snippet: `${date ? `[${new Date(date).toISOString().slice(0, 10)}] ` : ''}${htmlToText(field(item, 'description')).text}`.slice(0, 300),
    });
    if (results.length >= 6) break;
  }
  return results;
}

/**
 * Web search. With a TAVILY_API_KEY or BRAVE_SEARCH_API_KEY in apps/api/.env it uses that search API.
 * Without one it combines free sources: DuckDuckGo when it allows the request, Bing News for current
 * events, and Wikipedia for background.
 */
export async function webSearch(query: string) {
  const errors: string[] = [];
  const attempt = async (name: string, run: () => Promise<SearchResult[]>) => {
    try {
      return await run();
    } catch (e) {
      errors.push(`${name}: ${(e as Error).message}`);
      return [];
    }
  };

  for (const [name, key, run] of [
    ['Tavily', process.env.TAVILY_API_KEY, tavily],
    ['Brave', process.env.BRAVE_SEARCH_API_KEY, brave],
  ] as const) {
    if (!key) continue;
    const results = await attempt(name, () => run(query, key));
    if (results.length) return { engine: name, results };
  }

  const [ddg, news, wiki] = await Promise.all([
    attempt('DuckDuckGo', () => duckDuckGo(query)),
    attempt('Bing News', () => bingNews(query)),
    attempt('Wikipedia', () => wikipediaSearch(query, 3)),
  ]);
  const engines = [ddg.length && 'DuckDuckGo', news.length && 'Bing News', wiki.length && 'Wikipedia'].filter(Boolean);
  const seen = new Set<string>();
  const results = [...ddg, ...news.slice(0, ddg.length ? 3 : 6), ...wiki].filter((r) => !seen.has(r.url) && seen.add(r.url));
  return results.length
    ? { engine: engines.join(' + '), results }
    : { engine: 'none', results, error: errors.join('; ') };
}

export async function readPage(url: string, maxChars = MAX_PAGE_CHARS) {
  const { res, finalUrl } = await safeFetch(url);
  if (!res.ok) throw new Error(`The page returned HTTP ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (!/text\/html|text\/plain|application\/xhtml/.test(type)) throw new Error(`Cannot read this type of file (${type || 'unknown'})`);
  const body = await readCapped(res);
  const { title, text } = type.includes('html') ? htmlToText(body) : { title: '', text: body };
  return {
    url: finalUrl,
    title,
    text: text.slice(0, maxChars),
    truncated: text.length > maxChars,
    ...(text.length < 200 && { note: 'Almost no readable text: the site probably needs JavaScript. Try another result.' }),
  };
}

export async function wikipedia(query: string) {
  const hits = await wikipediaSearch(query, 1);
  if (!hits.length) return { found: false as const };
  const { title, url } = hits[0];
  const r = await fetch(
    `https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&exsectionformat=plain&format=json&titles=${encodeURIComponent(title)}`,
    { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15_000) },
  );
  const pages = ((await r.json()) as { query: { pages: Record<string, { extract?: string }> } }).query.pages;
  const extract = Object.values(pages)[0]?.extract ?? '';
  return { found: true as const, title, url, text: extract.slice(0, MAX_PAGE_CHARS) };
}

// ---------- AI SDK tool definitions ----------

/** A short record of each tool call, shown under the reply as "research steps". */
export interface ResearchStep {
  tool: string;
  input: string;
  ok: boolean;
  detail?: string;
}

/**
 * Builds the tool set for one run. `trace` collects steps and the pages actually read,
 * which become the reply's sources.
 */
export interface ResearchTrace {
  steps: ResearchStep[];
  /** Pages the agent actually opened. */
  sources: Map<string, string | undefined>;
  /** Every search result the agent saw; the ones its answer cites become sources too. */
  searchResults: Map<string, string>;
  /** Images made by create_image during the run. */
  images?: { data: Uint8Array; mediaType: string }[];
}

export function buildResearchTools(names: string[], trace: ResearchTrace, opts: { pollinationsKey?: string } = {}) {
  const tools: ToolSet = {};
  const wrap = async <T>(name: ToolName, input: string, fn: () => Promise<T>, detail: (r: T) => string) => {
    try {
      const r = await fn();
      trace.steps.push({ tool: name, input, ok: true, detail: detail(r) });
      return r;
    } catch (e) {
      const message = (e as Error).message;
      trace.steps.push({ tool: name, input, ok: false, detail: message });
      return { error: message };
    }
  };

  if (names.includes('web_search'))
    tools.web_search = tool({
      description:
        'Search the web for current information. Returns titles, URLs and short snippets. ' +
        'Then use read_page on the most relevant URLs to read the actual content before answering.',
      inputSchema: z.object({ query: z.string().min(2).describe('Search query, specific and in English where possible') }),
      execute: ({ query }) =>
        wrap('web_search', query, async () => {
          const r = await webSearch(query);
          for (const x of r.results) trace.searchResults.set(x.url, x.title);
          return r;
        }, (r) => `${r.results.length} results via ${r.engine}`),
    });

  if (names.includes('read_page'))
    tools.read_page = tool({
      description: 'Open a public web page and return its main text (up to about 8,000 characters). Use it to verify facts and get details.',
      inputSchema: z.object({ url: z.string().url().describe('Full http(s) URL of the page') }),
      execute: ({ url }) =>
        wrap('read_page', url, async () => {
          const page = await readPage(url);
          trace.sources.set(page.url, page.title || undefined);
          return page;
        }, (p) => p.title || p.url),
    });

  if (names.includes('wikipedia'))
    tools.wikipedia = tool({
      description: 'Look up a topic on Wikipedia and return the article text. Good for background facts, definitions and history.',
      inputSchema: z.object({ topic: z.string().min(2) }),
      execute: ({ topic }) =>
        wrap('wikipedia', topic, async () => {
          const r = await wikipedia(topic);
          if (r.found) trace.sources.set(r.url, `${r.title} — Wikipedia`);
          return r;
        }, (r) => (r.found ? r.title : 'no article found')),
    });

  if (names.includes('create_image'))
    tools.create_image = tool({
      description:
        'Create a picture from a text description (free Pollinations.ai service). Write a detailed English prompt: subject, style, ' +
        'composition, colours, lighting. The image is attached to your reply automatically; do not paste links to it. ' +
        `At most ${MAX_CREATED_IMAGES} images per reply.`,
      inputSchema: z.object({
        prompt: z.string().min(3).max(1500).describe('Detailed description of the image'),
        width: z.number().int().min(256).max(1536).optional().describe('Pixels, default 1024'),
        height: z.number().int().min(256).max(1536).optional().describe('Pixels, default 1024'),
      }),
      execute: ({ prompt, width, height }) =>
        wrap('create_image', prompt, async () => {
          trace.images ??= [];
          if (trace.images.length >= MAX_CREATED_IMAGES) throw new Error(`Limit of ${MAX_CREATED_IMAGES} images per reply reached`);
          const img = await createImage(prompt, { width, height, apiKey: opts.pollinationsKey });
          trace.images.push({ data: img.data, mediaType: img.mediaType });
          return { created: true, image: trace.images.length };
        }, (r) => `image ${r.image} created`),
    });

  return tools;
}

/**
 * The sources shown under a reply: pages the agent opened, search results its answer links to
 * (it often cites a result without opening it), and any sources the provider's own search reported.
 */
export function collectSources(
  trace: Pick<ResearchTrace, 'sources' | 'searchResults'>,
  providerSources: { sourceType: string; url?: string; title?: string }[],
  answer: string,
) {
  const all = new Map(trace.sources);
  for (const [url, title] of trace.searchResults) if (!all.has(url) && answer.includes(url)) all.set(url, title);
  for (const src of providerSources) if (src.sourceType === 'url' && src.url && !all.has(src.url)) all.set(src.url, src.title);
  return [...all].map(([url, title]) => ({ url, title }));
}

/**
 * Pages Groq's built-in browser search used, read from raw Groq responses
 * (choices[].message.executed_tools[].search_results.results[]). De-duplicated, at most 12.
 */
export function groqBrowsedPages(bodies: unknown[]) {
  type Body = { choices?: { message?: { executed_tools?: { search_results?: { results?: { url?: string; title?: string }[] } }[] } }[] };
  const seen = new Map<string, string | undefined>();
  for (const body of bodies as Body[])
    for (const choice of body?.choices ?? [])
      for (const t of choice.message?.executed_tools ?? [])
        for (const r of t.search_results?.results ?? [])
          if (r.url && /^https?:/.test(r.url) && !seen.has(r.url) && seen.size < 12) seen.set(r.url, r.title);
  return [...seen].map(([url, title]) => ({ sourceType: 'url', url, title }));
}
