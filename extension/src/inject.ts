/**
 * Runs inside the web page (through chrome.scripting) when the person asks AIOS about it.
 * It must be completely self-contained: Chrome sends this function's source to the page.
 *
 * It reads only text that is visible on screen. Form fields (passwords included) are never read.
 * With `scroll` it first scrolls down the page a screen at a time, so articles that load more text
 * as you scroll are read in full, then puts the page back where the person was.
 * It prefers the article itself over menus, footers and side columns.
 */
export interface PageText {
  title: string;
  url: string;
  selection: string;
  text: string;
  truncated: boolean;
  /** True when the page was scrolled to load the rest of it. */
  scrolled: boolean;
}

export async function extractPage(maxChars: number, scroll = false): Promise<PageText> {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'IFRAME', 'CANVAS', 'TEMPLATE']);
  const BLOCK = 'p,div,li,h1,h2,h3,h4,h5,h6,tr,section,article,pre,blockquote,td,th,dt,dd,header,footer,main,aside,figcaption';
  const CHROME = 'nav, footer, aside, [role="navigation"], [role="banner"], [role="complementary"], [role="contentinfo"]';
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const selection = String(window.getSelection?.() ?? '').replace(/\s+\n/g, '\n').trim();

  // 1. Scroll through the page so lazily loaded text appears (bounded: at most 14 screens and 6 seconds).
  let scrolled = false;
  if (scroll && typeof window.scrollTo === 'function') {
    const startX = window.scrollX;
    const startY = window.scrollY;
    const step = Math.max(400, Math.round(window.innerHeight * 0.85));
    const deadline = Date.now() + 6000;
    let y = 0;
    for (let i = 0; i < 14 && Date.now() < deadline; i++) {
      window.scrollTo({ top: y, left: 0, behavior: 'instant' });
      scrolled = true;
      await sleep(220); // time for the page to fetch and show what is below
      if (y + window.innerHeight >= document.documentElement.scrollHeight - 5) break; // reached the end
      y += step;
    }
    window.scrollTo({ top: startY, left: startX, behavior: 'instant' });
  }

  // 2. Find the part of the page that is the content: the biggest article, else <main>, else everything.
  const length = (el: Element) => (el.textContent ?? '').trim().length;
  const article = [...document.querySelectorAll('article')].sort((a, b) => length(b) - length(a))[0];
  const main = document.querySelector('main, [role="main"]');
  let root: Element = document.body ?? document.documentElement;
  for (const candidate of [article, main]) {
    if (candidate && length(candidate) >= 600) {
      root = candidate;
      break;
    }
  }

  // 3. Read its visible text. First without menus, footers and side columns; if that leaves almost nothing, with them.
  function read(skipChrome: boolean) {
    let text = '';
    let truncated = false;
    let lastBlock: Element | null = null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || SKIP.has(parent.tagName.toUpperCase())) continue;
      const value = (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
      if (!value) continue;
      // Hidden text (menus, collapsed panels, aria-hidden) is not what the person is reading.
      if (typeof parent.checkVisibility === 'function' && !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      if (parent.closest('[aria-hidden="true"], [hidden]')) continue;
      if (skipChrome && parent.closest(CHROME)) continue;
      const block = parent.closest(BLOCK);
      if (text && block !== lastBlock) text += '\n';
      else if (text) text += ' ';
      lastBlock = block;
      text += value;
      if (text.length > maxChars) {
        text = text.slice(0, maxChars);
        truncated = true;
        break;
      }
    }
    return { text, truncated };
  }
  let result = read(true);
  if (result.text.length < 300) result = read(false);

  return { title: document.title, url: location.href, selection, text: result.text, truncated: result.truncated, scrolled };
}
