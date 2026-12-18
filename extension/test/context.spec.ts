import { describe, expect, it } from 'vitest';
import { buildMessage, hostOf, MAX_CONTEXT_CHARS, MAX_MESSAGE_CHARS, parseMessage } from '../src/context.js';

const page = { kind: 'page' as const, title: 'Pricing "2026"', url: 'https://example.com/pricing?x=1', text: 'Plan A costs 10 USD.' };

describe('page context in messages', () => {
  it('puts the page first and the question last, and reads it back', () => {
    const msg = buildMessage('  What does Plan A cost?  ', [page]);
    expect(msg.startsWith('[Web page context — "Pricing \'2026\'" — https://example.com/pricing?x=1]')).toBe(true);
    expect(msg.endsWith('What does Plan A cost?')).toBe(true);
    const parsed = parseMessage(msg);
    expect(parsed.question).toBe('What does Plan A cost?');
    expect(parsed.contexts).toEqual([{ selected: false, title: "Pricing '2026'", url: 'https://example.com/pricing?x=1', chars: 20 }]);
  });

  it('handles several contexts, selections and plain messages', () => {
    const msg = buildMessage('Compare them', [page, { ...page, kind: 'selection', title: 'Other', url: 'https://o.com' }]);
    const parsed = parseMessage(msg);
    expect(parsed.contexts.map((c) => c.selected)).toEqual([false, true]);
    expect(parsed.question).toBe('Compare them');
    expect(parseMessage('Just a question')).toEqual({ question: 'Just a question', contexts: [] });
  });

  it('keeps messages inside the limits the server accepts', () => {
    const huge = { ...page, text: 'x'.repeat(50_000) };
    const msg = buildMessage('y'.repeat(30_000), [huge]);
    expect(msg.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
    const onlyContext = buildMessage('Q', [huge]);
    expect(onlyContext.length).toBeLessThan(MAX_CONTEXT_CHARS + 500);
  });

  it('names the site without the path', () => {
    expect(hostOf('https://www.example.com/a/b?c')).toBe('www.example.com');
    expect(hostOf('not a url')).toBe('not a url');
  });
});
