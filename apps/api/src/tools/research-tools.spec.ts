import { htmlToText, readPage } from './research-tools.js';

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
});
