// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractPage } from '../src/inject.js';

beforeEach(() => {
  document.title = 'Test page';
  document.body.innerHTML = '';
});

describe('extractPage', () => {
  it('reads visible text with paragraph breaks, and the title and address', async () => {
    document.body.innerHTML = '<h1>Hello</h1><p>First   paragraph</p><div>Second <b>bold</b> bit</div>';
    const r = await extractPage(1000);
    expect(r.title).toBe('Test page');
    expect(r.url).toMatch(/^http/);
    expect(r.text).toBe('Hello\nFirst paragraph\nSecond bold bit');
    expect(r.truncated).toBe(false);
    expect(r.scrolled).toBe(false);
  });

  it('never reads form fields, scripts, styles or hidden text', async () => {
    document.body.innerHTML = `
      <p>Visible</p>
      <input type="password" value="hunter2"><input value="secret-name">
      <textarea>draft with a private note</textarea>
      <select><option>option text</option></select>
      <script>var token = "abc"</script><style>.a{color:red}</style><noscript>enable js</noscript>
      <div hidden>hidden div</div><div aria-hidden="true">aria hidden</div>`;
    const r = await extractPage(1000);
    expect(r.text).toBe('Visible');
    for (const secret of ['hunter2', 'secret-name', 'private note', 'option text', 'token', 'color:red', 'enable js', 'hidden div', 'aria hidden'])
      expect(r.text).not.toContain(secret);
  });

  it('stops at the limit and says so', async () => {
    document.body.innerHTML = '<p>' + 'word '.repeat(500) + '</p>';
    const r = await extractPage(100);
    expect(r.text.length).toBe(100);
    expect(r.truncated).toBe(true);
  });

  it('reports the selection', async () => {
    document.body.innerHTML = '<p id="p">Select this sentence please</p>';
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('p')!);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    expect((await extractPage(1000)).selection).toBe('Select this sentence please');
  });

  it('is self-contained: it still works after being turned into text and run elsewhere, as Chrome does', async () => {
    document.body.innerHTML = '<p>Serialized run</p><input value="nope">';
    // Chrome sends the function's source into the page; anything it borrowed from outside would be missing there.
    const rebuilt = new Function(`return (${extractPage.toString()})`)() as typeof extractPage;
    expect((await rebuilt(500)).text).toBe('Serialized run');
  });
});

describe('extractPage picks the article, not the page furniture', () => {
  const longText = 'The government announced a new plan for regional hospitals this week. '.repeat(12);

  it('reads the article and leaves out menus, side columns and footers', async () => {
    document.body.innerHTML = `
      <nav>Home | Videos | Cricket | Entertainment</nav>
      <aside>Advertisement: buy a smarter wire</aside>
      <article><h1>Hospitals plan</h1><p>${longText}</p></article>
      <footer>Terms of use | Privacy | Contact us</footer>`;
    const r = await extractPage(20_000);
    expect(r.text).toContain('Hospitals plan');
    expect(r.text).toContain('regional hospitals');
    for (const noise of ['Cricket', 'Advertisement', 'Terms of use']) expect(r.text).not.toContain(noise);
  });

  it('chooses the biggest article when a page has several teasers', async () => {
    document.body.innerHTML = `
      <article><h2>Teaser one</h2><p>Short blurb.</p></article>
      <article><h2>The long read</h2><p>${longText}</p></article>`;
    const r = await extractPage(20_000);
    expect(r.text).toContain('The long read');
    expect(r.text).not.toContain('Teaser one');
  });

  it('uses <main> when there is no article, and everything when there is neither', async () => {
    document.body.innerHTML = `<header>Site name</header><main><p>${longText}</p></main><div>Sidebar links</div>`;
    const withMain = await extractPage(20_000);
    expect(withMain.text).toContain('regional hospitals');
    expect(withMain.text).not.toContain('Sidebar links');

    document.body.innerHTML = '<div>Just a little page</div><nav>Tiny menu</nav>';
    const plain = await extractPage(20_000);
    expect(plain.text).toContain('Just a little page');
    expect(plain.text).toContain('Tiny menu'); // too little left without the menu, so nothing is left out
  });
});

describe('extractPage with scrolling', () => {
  it('scrolls down through the page and puts the person back where they were', async () => {
    document.body.innerHTML = '<p>Top of the page</p>';
    Object.defineProperty(window, 'innerHeight', { value: 500, configurable: true });
    Object.defineProperty(document.documentElement, 'scrollHeight', { value: 2000, configurable: true });
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true });
    Object.defineProperty(window, 'scrollY', { value: 120, configurable: true });
    const calls: { top: number }[] = [];
    window.scrollTo = vi.fn((arg: unknown) => void calls.push(arg as { top: number })) as unknown as typeof window.scrollTo;

    const r = await extractPage(1000, true);
    expect(r.scrolled).toBe(true);
    const tops = calls.map((c) => c.top);
    expect(tops[0]).toBe(0);
    expect(tops.length).toBeGreaterThan(3); // several screens down the page
    expect(tops.slice(0, -1)).toEqual([...tops.slice(0, -1)].sort((a, b) => a - b)); // always moving down
    expect(tops.at(-1)).toBe(120); // back to where the person was
    expect(calls.every((c) => (c as { behavior?: string }).behavior === 'instant')).toBe(true);
  }, 15_000);

  it('does not scroll unless asked', async () => {
    window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
    await extractPage(1000, false);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });
});
