/** How page text travels inside a chat message, and how it is shown again afterwards. */

export const MAX_CONTEXT_CHARS = 12_000;
export const MAX_MESSAGE_CHARS = 20_000;

export interface PageContext {
  kind: 'page' | 'selection';
  title: string;
  url: string;
  text: string;
}

const START = '[Web page context';
const END = '[End of web page context]';

/** Page text goes first, clearly fenced, so the agent knows which part is the person's question. */
export function buildMessage(question: string, contexts: PageContext[]): string {
  const blocks = contexts.map(
    (c) =>
      `${START} — ${c.kind === 'selection' ? 'selected text from ' : ''}"${c.title.replace(/"/g, "'").slice(0, 120)}" — ${c.url.slice(0, 300)}]\n` +
      `${c.text.slice(0, MAX_CONTEXT_CHARS)}\n${END}\n\n`,
  );
  return (blocks.join('') + question.trim()).slice(0, MAX_MESSAGE_CHARS);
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
