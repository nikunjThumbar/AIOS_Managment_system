import { describe, expect, it } from 'vitest';
import { buildMessage, buildTaskDescription, hostOf, looksLikePageQuestion, MAX_CONTEXT_CHARS, MAX_CONTEXTS, MAX_MESSAGE_CHARS, MAX_QUESTION_CHARS, parseMessage } from '../src/context.js';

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
    const onlyContext = buildMessage('Q', [huge]);
    expect(onlyContext.length).toBeLessThan(MAX_CONTEXT_CHARS + 700);
    expect(buildMessage('y'.repeat(30_000), [huge, huge, huge, huge]).length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
  });

  it('never loses the question when several long pages are shared', () => {
    const pages = ['one', 'two', 'three', 'four'].map((n) => ({ ...page, title: `Tab ${n}`, url: `https://example.com/${n}`, text: `${n} `.repeat(20_000) }));
    for (const count of [1, 2, 3, 4]) {
      const msg = buildMessage('Compare these pages and list the differences.', pages.slice(0, count));
      expect(msg.endsWith('Compare these pages and list the differences.')).toBe(true);
      expect(msg.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
      const parsed = parseMessage(msg);
      expect(parsed.question).toBe('Compare these pages and list the differences.');
      expect(parsed.contexts.map((c) => c.title)).toEqual(['one', 'two', 'three', 'four'].slice(0, count).map((n) => `Tab ${n}`));
      for (const c of parsed.contexts) expect(c.chars).toBeGreaterThan(1500); // every page keeps a useful share
    }
    // A very long question is kept whole up to its limit, and pages shrink to fit.
    const long = 'q'.repeat(MAX_QUESTION_CHARS);
    const msg = buildMessage(long, pages);
    expect(msg.endsWith(long)).toBe(true);
    expect(msg.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
  });

  it('shares at most the allowed number of pages', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...page, url: `https://example.com/${i}` }));
    expect(parseMessage(buildMessage('Q', many)).contexts).toHaveLength(MAX_CONTEXTS);
  });

  it('names the site without the path', () => {
    expect(hostOf('https://www.example.com/a/b?c')).toBe('www.example.com');
    expect(hostOf('not a url')).toBe('not a url');
  });
});

describe('looksLikePageQuestion', () => {
  it.each([
    'summarize this article',
    'Summarise this',
    'check the current tab and summarize the article',
    'check this current tab and summarise the article',
    'What does this page say about pricing?',
    'give me the key points of this website',
    'Explain this page in simple words',
    'translate this',
    'read the open tab and list the numbers',
    'tl;dr of this post',
    'Who is mentioned in the article?',
    'extract the dates from the page',
    'analyze it',
    'what is on the active tab?',
    'Summarize blog article',
    'summarise article',
    'read the blog post and give me the main points',
    'review the page for spelling mistakes',
    'check tab',
  ])('reads the tab for: %s', (message) => {
    expect(looksLikePageQuestion(message)).toBe(true);
  });

  it.each([
    'Write a short checklist for onboarding a new colleague',
    'Draft an email to the client about the delay',
    'What is the capital of France?',
    'Create a logo for a coffee shop',
    'Explain how photosynthesis works',
    'Write a short article about cats',
    'How do I open a new tab in Chrome?',
    'Write a blog article about remote work',
    'Review the quarterly budget and list the risks',
    'Check the grammar of: I has a apple',
    '',
  ])('does not read the tab for: %s', (message) => {
    expect(looksLikePageQuestion(message)).toBe(false);
  });
});

describe('buildTaskDescription', () => {
  const page = { kind: 'page' as const, title: 'Blog: remote work', url: 'https://blog.example.com/remote', text: 'Remote work grew 40%.' };

  it('puts the question first (it becomes the task title) and the page after it', () => {
    const d = buildTaskDescription('summarize blog article', [page]);
    expect(d.startsWith('summarize blog article\n\n[Web page context')).toBe(true);
    expect(d).toContain('Remote work grew 40%.');
    expect(d.endsWith('[End of web page context]')).toBe(true);
  });

  it('is just the question when there is no page, and stays inside the size limit with long pages', () => {
    expect(buildTaskDescription('  plan the move  ', [])).toBe('plan the move');
    const huge = { ...page, text: 'x'.repeat(50_000) };
    const d = buildTaskDescription('q'.repeat(MAX_QUESTION_CHARS), [huge, huge, huge, huge]);
    expect(d.length).toBeLessThanOrEqual(MAX_MESSAGE_CHARS);
    expect(d.startsWith('q'.repeat(100))).toBe(true);
  });
});
