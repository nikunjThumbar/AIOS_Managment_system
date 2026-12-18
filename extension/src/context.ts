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

/**
 * Page text goes first, clearly fenced, so the agent knows which part is the person's question.
 * The question is always kept whole: the pages share whatever room is left, so several long pages
 * are each shortened instead of pushing the question out of the message.
 */
export function buildMessage(question: string, contexts: PageContext[]): string {
  const q = question.trim().slice(0, MAX_QUESTION_CHARS);
  const used = contexts.slice(0, MAX_CONTEXTS);
  const room = MAX_MESSAGE_CHARS - q.length;
  const each = used.length ? Math.min(MAX_CONTEXT_CHARS, Math.floor(room / used.length) - HEADER_ROOM) : 0;
  const blocks = used.map(
    (c) =>
      `${START} — ${c.kind === 'selection' ? 'selected text from ' : ''}"${c.title.replace(/"/g, "'").slice(0, 120)}" — ${c.url.slice(0, 300)}]\n` +
      `${c.text.slice(0, Math.max(0, each))}\n${END}\n\n`,
  );
  return blocks.join('') + q;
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

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};
