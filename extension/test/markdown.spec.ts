import { describe, expect, it } from 'vitest';
import { escapeHtml, renderMarkdown } from '../src/markdown.js';

describe('renderMarkdown', () => {
  it('formats the basics', () => {
    expect(renderMarkdown('Hello **world**')).toBe('<p>Hello <strong>world</strong></p>');
    expect(renderMarkdown('Use `npm test` now')).toBe('<p>Use <code>npm test</code> now</p>');
    expect(renderMarkdown('# Title\ntext')).toBe('<h3>Title</h3><p>text</p>');
    expect(renderMarkdown('- one\n- two\n\n1. a\n2. b')).toBe('<ul><li>one</li><li>two</li></ul><ol><li>a</li><li>b</li></ol>');
    expect(renderMarkdown('line one\nline two')).toBe('<p>line one<br>line two</p>');
    expect(renderMarkdown('```js\nconst a = 1 < 2;\n```')).toBe('<pre><code>const a = 1 &lt; 2;</code></pre>');
  });

  it('renders tables and rules', () => {
    expect(renderMarkdown('| Metric | Value |\n|--------|:-----:|\n| Revenue | **4.2M** |\n| Costs | +6% |')).toBe(
      '<table><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody><tr><td>Revenue</td><td><strong>4.2M</strong></td></tr><tr><td>Costs</td><td>+6%</td></tr></tbody></table>',
    );
    expect(renderMarkdown('Above\n\n---\n\nBelow')).toBe('<p>Above</p><hr><p>Below</p>');
    // A lone pipe line is just text, and short rows are padded rather than breaking the table.
    expect(renderMarkdown('| not a table |')).toBe('<p>| not a table |</p>');
    expect(renderMarkdown('| A | B |\n|---|---|\n| only one |')).toContain('<td>only one</td><td></td>');
  });

  it('turns links into safe links, trimming punctuation', () => {
    expect(renderMarkdown('See [the docs](https://example.com/a?b=1&c=2).')).toBe(
      '<p>See <a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">the docs</a>.</p>',
    );
    expect(renderMarkdown('Source: https://example.com/page.')).toBe(
      '<p>Source: <a href="https://example.com/page" target="_blank" rel="noopener noreferrer">https://example.com/page</a>.</p>',
    );
    expect(renderMarkdown('("https://example.com/x")')).toContain('href="https://example.com/x"');
  });

  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    '[click](javascript:alert(1))',
    '[click](JaVaScRiPt:alert(1))',
    '[x](https://a.com" onmouseover="alert(1))',
    'https://a.com/"onmouseover="alert(1)',
    '<a href="https://evil.com">x</a>',
    '```\n</code></pre><script>alert(1)</script>\n```',
    '`<b>`',
    '**<i>bold</i>**',
    '# <svg onload=alert(1)>',
    '- <iframe src=//evil>',
    '> <style>*{}</style>',
    '[a](data:text/html;base64,PHNjcmlwdD4=)',
    '| <img src=x onerror=alert(1)> | **b** |\n|---|---|\n| <script>x</script> | [l](javascript:alert(1)) |',
  ])('never lets markup through: %s', (attack) => {
    const html = renderMarkdown(attack);
    // The only tags in the output are ones this renderer adds itself.
    const tags = [...html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>/gi)];
    for (const [, closing, name, attrs] of tags) {
      expect(['p', 'strong', 'code', 'pre', 'a', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'br', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td']).toContain(name.toLowerCase());
      if (closing || name.toLowerCase() !== 'a') expect(attrs.trim()).toBe('');
      else expect(attrs).toMatch(/^ href="https?:\/\/[^"<>]*" target="_blank" rel="noopener noreferrer"$/);
    }
  });

  it('does not make links from non-http addresses', () => {
    for (const bad of ['[click](javascript:alert(1))', '[x](data:text/html;base64,PHNjcmlwdD4=)', '[x](//evil.com)', '[x](ftp://a.com/f)'])
      expect(renderMarkdown(bad)).not.toContain('<a ');
  });

  it('escapes text', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });
});
