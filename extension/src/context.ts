/** How page text travels inside a chat message, and how it is shown again afterwards. */

export const MAX_CONTEXT_CHARS = 12_000;
export const MAX_MESSAGE_CHARS = 20_000;
/** How many pages or selections can be shared in one message. */
export const MAX_CONTEXTS = 4;
/** The longest question; the rest of the room goes to the pages. */
export const MAX_QUESTION_CHARS = 12_000;
/** Room kept for each page's heading (title and address are cut to fit inside this). */
const HEADER_ROOM = 600;

export interface PageContext {
  kind: 'page' | 'selection';
  title: string;
  url: string;
  text: string;
}

const START = '[Web page context';
const END = '[End of web page context]';

/** The fenced page blocks; the pages share whatever room is left after the question. */
function pageBlocks(contexts: PageContext[], reserved: number): string {
  const used = contexts.slice(0, MAX_CONTEXTS);
  const room = MAX_MESSAGE_CHARS - reserved;
  const each = used.length ? Math.min(MAX_CONTEXT_CHARS, Math.floor(room / used.length) - HEADER_ROOM) : 0;
  return used
    .map(
      (c) =>
        `${START} — ${c.kind === 'selection' ? 'selected text from ' : ''}"${c.title.replace(/"/g, "'").slice(0, 120)}" — ${c.url.slice(0, 300)}]\n` +
        `${c.text.slice(0, Math.max(0, each))}\n${END}\n\n`,
    )
    .join('');
}

/**
 * Page text goes first, clearly fenced, so the agent knows which part is the person's question.
 * The question is always kept whole: the pages share whatever room is left, so several long pages
 * are each shortened instead of pushing the question out of the message.
 */
export function buildMessage(question: string, contexts: PageContext[]): string {
  const q = question.trim().slice(0, MAX_QUESTION_CHARS);
  return pageBlocks(contexts, q.length) + q;
}

/** For tasks: the question comes first (it becomes the task's title), then the page it is about. */
export function buildTaskDescription(question: string, contexts: PageContext[]): string {
  const q = question.trim().slice(0, MAX_QUESTION_CHARS);
  const blocks = pageBlocks(contexts, q.length + 2).trimEnd();
  return blocks ? `${q}\n\n${blocks}` : q;
}

export interface ParsedMessage {
  question: string;
  contexts: { title: string; url: string; selected: boolean; chars: number }[];
}

/** Splits a stored message back into the person's question and short labels for the pasted page text. */
export function parseMessage(content: string): ParsedMessage {
  const contexts: ParsedMessage['contexts'] = [];
  let rest = content;
  const re = /^\[Web page context — (selected text from )?"(.*?)" — (.*?)\]\n([\s\S]*?)\n\[End of web page context\]\n\n/;
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    contexts.push({ selected: !!m[1], title: m[2], url: m[3], chars: m[4].length });
    rest = rest.slice(m[0].length);
  }
  return { question: rest, contexts };
}

/**
 * Does this message talk about the page the person is looking at ("summarize this article",
 * "check the current tab and tell me the key points")? Then the extension reads that tab by itself,
 * so nobody has to press the ＋ Page button first.
 */
export function looksLikePageQuestion(message: string): boolean {
  const m = message.toLowerCase();
  const thing = '(?:page|tab|article|site|website|web ?page|story|post|blog|document|link|screen)';
  return (
    new RegExp(`\\b(?:this|current|open|active|opened|the (?:open|current|active)|my (?:current|open))\\s+${thing}\\b`).test(m) ||
    new RegExp(`\\b(?:on|in|from|of) the ${thing}\\b`).test(m) ||
    /\b(?:summari[sz]e|summary of|tl;?dr|key points (?:of|from)|read|check|analy[sz]e|explain|translate)\s+(?:this|it|that)\b/.test(m) ||
    // "summarize blog article", "read the post", "check tab": a reading verb straight onto the thing itself.
    new RegExp(`\\b(?:summari[sz]e|summary of|analy[sz]e|review|read|check|extract from)\\s+(?:the\\s+)?(?:blog\\s+|news\\s+)?${thing}\\b`).test(m) ||
    /\bthe article\b/.test(m)
  );
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};
