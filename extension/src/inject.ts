/**
 * Runs inside the web page (through chrome.scripting) when the person asks AIOS about it.
 * It must be completely self-contained: Chrome sends this function's source to the page.
 * It reads only text that is visible on screen. Form fields (passwords included) are never read.
 */
export interface PageText {
  title: string;
  url: string;
  selection: string;
  text: string;
  truncated: boolean;
}

export function extractPage(maxChars: number): PageText {
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'IFRAME', 'CANVAS', 'TEMPLATE']);
  const BLOCK = 'p,div,li,h1,h2,h3,h4,h5,h6,tr,section,article,pre,blockquote,td,th,dt,dd,header,footer,main,aside,figcaption';
  const selection = String(window.getSelection?.() ?? '').replace(/\s+\n/g, '\n').trim();

  let text = '';
  let truncated = false;
  let lastBlock: Element | null = null;
  const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || SKIP.has(parent.tagName.toUpperCase())) continue;
    const value = (node.nodeValue ?? '').replace(/\s+/g, ' ').trim();
    if (!value) continue;
    // Hidden text (menus, collapsed panels, aria-hidden) is not what the person is reading.
    if (typeof parent.checkVisibility === 'function' && !parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    if (parent.closest('[aria-hidden="true"], [hidden]')) continue;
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
  return { title: document.title, url: location.href, selection, text, truncated };
}
