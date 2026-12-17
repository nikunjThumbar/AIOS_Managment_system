import { collectSources, groqBrowsedPages, htmlToText, readPage } from './research-tools.js';

describe('research tools', () => {
  it('extracts readable text and drops scripts, styles and navigation', () => {
    const { title, text } = htmlToText(
      '<html><head><title>Hello &amp; welcome</title><style>p{}</style></head><body>' +
        '<nav>Menu</nav><article><h1>Heading</h1><p>First &quot;para&quot;</p><script>alert(1)</script><p>Second</p></article>' +
        '<footer>Footer</footer></body></html>',
    );
    expect(title).toBe('Hello & welcome');
    expect(text).toContain('Heading');
    expect(text).toContain('First "para"');
    expect(text).toContain('Second');
    expect(text).not.toMatch(/Menu|Footer|alert/);
  });

  it.each([
    ['http://localhost:4000/api/health', /Local and internal/],
    ['http://127.0.0.1/', /Private network/],
    ['http://10.0.0.5/admin', /Private network/],
    ['http://169.254.169.254/latest/meta-data', /Private network/],
    ['http://[::1]/', /Private network/],
    ['file:///etc/passwd', /Only http and https/],
    ['http://user:pass@example.com/', /credentials/],
  ])('refuses to read %s', async (url, message) => {
    await expect(readPage(url)).rejects.toThrow(message);
  });

  it('lists opened pages, cited search results and provider sources, without duplicates', () => {
    const trace = {
      sources: new Map([['https://read.example/a', 'Opened page']]),
      searchResults: new Map([
        ['https://news.example/cited', 'Cited result'],
        ['https://news.example/ignored', 'Not cited'],
        ['https://read.example/a', 'Also a search hit'],
      ]),
    };
    const answer = 'Battery news (https://news.example/cited). Sources: https://read.example/a';
    const sources = collectSources(trace, [{ sourceType: 'url', url: 'https://provider.example/x', title: 'From provider' }], answer);
    expect(sources).toEqual([
      { url: 'https://read.example/a', title: 'Opened page' },
      { url: 'https://news.example/cited', title: 'Cited result' },
      { url: 'https://provider.example/x', title: 'From provider' },
    ]);
  });

  it('reads the pages Groq browser search used from raw responses', () => {
    const body = { choices: [{ message: { executed_tools: [{ search_results: { results: [
      { url: 'https://a.example/1', title: 'A' }, { url: 'https://a.example/1', title: 'dup' }, { url: 'javascript:x' }, { url: 'https://b.example/2' },
    ] } }] } }] };
    expect(groqBrowsedPages([undefined, body])).toEqual([
      { sourceType: 'url', url: 'https://a.example/1', title: 'A' },
      { sourceType: 'url', url: 'https://b.example/2', title: undefined },
    ]);
  });
});
