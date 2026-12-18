// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { extractPage } from '../src/inject.js';

beforeEach(() => {
  document.title = 'Test page';
  document.body.innerHTML = '';
});

describe('extractPage', () => {
  it('reads visible text with paragraph breaks, and the title and address', () => {
    document.body.innerHTML = '<h1>Hello</h1><p>First   paragraph</p><div>Second <b>bold</b> bit</div>';
    const r = extractPage(1000);
    expect(r.title).toBe('Test page');
    expect(r.url).toMatch(/^http/);
    expect(r.text).toBe('Hello\nFirst paragraph\nSecond bold bit');
    expect(r.truncated).toBe(false);
  });

  it('never reads form fields, scripts, styles or hidden text', () => {
    document.body.innerHTML = `
      <p>Visible</p>
      <input type="password" value="hunter2"><input value="secret-name">
      <textarea>draft with a private note</textarea>
      <select><option>option text</option></select>
      <script>var token = "abc"</script><style>.a{color:red}</style><noscript>enable js</noscript>
      <div hidden>hidden div</div><div aria-hidden="true">aria hidden</div>`;
    const r = extractPage(1000);
    expect(r.text).toBe('Visible');
    for (const secret of ['hunter2', 'secret-name', 'private note', 'option text', 'token', 'color:red', 'enable js', 'hidden div', 'aria hidden'])
      expect(r.text).not.toContain(secret);
  });

  it('stops at the limit and says so', () => {
    document.body.innerHTML = '<p>' + 'word '.repeat(500) + '</p>';
    const r = extractPage(100);
    expect(r.text.length).toBe(100);
    expect(r.truncated).toBe(true);
  });

  it('reports the selection', () => {
    document.body.innerHTML = '<p id="p">Select this sentence please</p>';
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('p')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    expect(extractPage(1000).selection).toBe('Select this sentence please');
  });

  it('is self-contained: it still works after being turned into text and run elsewhere, as Chrome does', () => {
    document.body.innerHTML = '<p>Serialized run</p><input value="nope">';
    // Chrome sends the function's source into the page; anything it borrowed from outside would be missing there.
    const rebuilt = new Function(`return (${extractPage.toString()})`)() as typeof extractPage;
    expect(rebuilt(500).text).toBe('Serialized run');
  });
});
