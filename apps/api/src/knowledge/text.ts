/**
 * Turning text into searchable passages: words for matching, and chunks for returning.
 * Everything here is plain functions with no database or network, so it is easy to test.
 */

const STOPWORDS = new Set(
  (
    'a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its may might more most my no not of on or our she so some such than that the their them then there these they this those to too was we were what when where which who whom why will with would you your ' +
    'about after all also any because before both each few just like many much other over same should still their those through under up very'
  ).split(' '),
);

/** A light, consistent suffix trim (applied to documents and questions alike) so "refunds" finds "refunded" and "policies" finds "policy". */
export function stem(word: string): string {
  if (!/^[a-z]+$/.test(word) || word.length < 4) return word;
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ied')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && /(?:xes|ches|shes|sses|zes)$/.test(word))
    return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us'))
    return word.slice(0, -1);
  return word;
}

/** Lower-case words and numbers (any language), without filler words. */
export function tokenize(text: string): string[] {
  const words =
    text
      .toLowerCase()
      .normalize('NFKC')
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const out: string[] = [];
  for (const w of words) {
    if (w.length < 2 && !/\p{N}/u.test(w)) continue;
    if (STOPWORDS.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

export interface ChunkOptions {
  /** Longest chunk, in characters. */
  max?: number;
  /** How much of the end of a chunk is repeated at the start of the next, so a sentence on a boundary is not lost. */
  overlap?: number;
  /** A final piece shorter than this is joined to the one before it. */
  min?: number;
}

/** Cleans up text that came out of a file: line endings, stray control characters, long runs of blank lines. */
export function normalizeText(text: string): string {
  return (
    text
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

function splitLong(paragraph: string, max: number): string[] {
  // Sentences first; a sentence that is still too long is cut at a space.
  const parts: string[] = [];
  let current = '';
  const push = () => {
    if (current.trim()) parts.push(current.trim());
    current = '';
  };
  for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
    if (sentence.length > max) {
      push();
      let rest = sentence;
      while (rest.length > max) {
        let cut = rest.lastIndexOf(' ', max);
        if (cut < max * 0.5) cut = max;
        parts.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      current = rest;
    } else if ((current + ' ' + sentence).length > max) {
      push();
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  push();
  return parts;
}

/** The last `overlap` characters of a chunk, starting at a word. */
const tail = (text: string, overlap: number) => {
  if (overlap <= 0 || text.length <= overlap) return '';
  const part = text.slice(-overlap);
  const space = part.indexOf(' ');
  return space >= 0 ? part.slice(space + 1) : part;
};

/** Splits a document into passages that follow its paragraphs, each about `max` characters. */
export function chunkText(
  input: string,
  { max = 1100, overlap = 150, min = 200 }: ChunkOptions = {},
): string[] {
  const text = normalizeText(input);
  if (!text) return [];
  const pieces = text
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .flatMap((p) => (p.length > max ? splitLong(p, max) : [p]));

  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    if (current && (current + '\n\n' + piece).length > max) {
      chunks.push(current);
      const carry = tail(current, overlap);
      current =
        carry && (carry + '\n\n' + piece).length <= max
          ? `${carry}\n\n${piece}`
          : piece;
    } else {
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) {
    if (chunks.length && current.length < min)
      chunks[chunks.length - 1] += `\n\n${current}`;
    else chunks.push(current);
  }
  return chunks;
}
