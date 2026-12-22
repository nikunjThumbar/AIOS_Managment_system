import { describe, expect, it } from 'vitest';
import { chunkText, normalizeText, stem, tokenize } from './text.js';
import { Bm25Index } from './bm25.js';

describe('tokenize and stem', () => {
  it('lower-cases, drops filler words and keeps numbers', () => {
    expect(
      tokenize(
        'The Refund Policy: customers can request a refund within 14 days.',
      ),
    ).toEqual([
      'refund',
      'policy',
      'customer',
      'request',
      'refund',
      'within',
      '14',
      'day',
    ]);
  });

  it('makes related word forms match each other', () => {
    for (const group of [
      ['refund', 'refunds', 'refunded', 'refunding'],
      ['policy', 'policies'],
      ['box', 'boxes'],
      ['invoice', 'invoices'],
      ['approve', 'approves'],
    ])
      expect(new Set(group.map(stem)).size, group.join(',')).toBe(1);
    // Words that only look alike stay apart.
    expect(stem('business')).toBe('business');
    expect(stem('status')).toBe('status');
    expect(stem('is')).toBe('is');
  });

  it('works on other languages and leaves them unstemmed', () => {
    expect(tokenize('سياسة الإرجاع خلال 14 يوما')).toEqual([
      'سياسة',
      'الإرجاع',
      'خلال',
      '14',
      'يوما',
    ]);
    expect(tokenize('Größe Änderung')).toEqual(['größe', 'änderung']);
  });
});

describe('chunkText', () => {
  const para = (n: number, word: string) =>
    Array.from({ length: n }, (_, i) => `${word} sentence number ${i}.`).join(
      ' ',
    );

  it('keeps short text as one chunk and ignores empty text', () => {
    expect(chunkText('Hello world.\n\nSecond paragraph.')).toEqual([
      'Hello world.\n\nSecond paragraph.',
    ]);
    expect(chunkText('  \n\n  ')).toEqual([]);
  });

  it('splits long text at paragraph boundaries into chunks no longer than the limit', () => {
    const text = [
      para(20, 'alpha'),
      para(20, 'beta'),
      para(20, 'gamma'),
      para(20, 'delta'),
    ].join('\n\n');
    const chunks = chunkText(text, { max: 700, overlap: 100, min: 150 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(700);
    // Everything is still there.
    for (const w of ['alpha', 'beta', 'gamma', 'delta'])
      expect(chunks.some((c) => c.includes(w))).toBe(true);
  });

  it('repeats the end of one chunk at the start of the next, so a boundary does not hide a sentence', () => {
    const text = [para(20, 'one'), para(20, 'two')].join('\n\n');
    const [a, b] = chunkText(text, { max: 600, overlap: 120, min: 100 });
    const lastWords = a.split(' ').slice(-4).join(' ');
    expect(b).toContain(lastWords);
  });

  it('cuts a huge paragraph (no blank lines at all) and a huge unbroken word run', () => {
    const wall = para(200, 'wall');
    const chunks = chunkText(wall, { max: 500, overlap: 0, min: 50 });
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(500);
    const glued = 'x'.repeat(2500);
    expect(
      chunkText(glued, { max: 500, overlap: 0 }).every((c) => c.length <= 500),
    ).toBe(true);
  });

  it('joins a tiny last piece to the one before', () => {
    const chunks = chunkText(`${para(30, 'long')}\n\nEnd.`, {
      max: 600,
      overlap: 0,
      min: 100,
    });
    expect(chunks.at(-1)).toContain('End.');
    expect(chunks.at(-1)!.length).toBeGreaterThan(20);
  });

  it('cleans line endings and control characters', () => {
    expect(normalizeText('\uFEFFa\r\nb\u0000c\n\n\n\nd  \n')).toBe(
      'a\nbc\n\nd',
    );
  });
});

describe('Bm25Index', () => {
  const docs = [
    {
      id: 'refund',
      text: 'Refund policy: customers can request a refund within 14 days of delivery. Refunds over 500 USD need manager approval.',
    },
    {
      id: 'shipping',
      text: 'Shipping takes 3 to 5 business days. Express shipping is available for an extra fee.',
    },
    {
      id: 'leave',
      text: 'Employees receive 25 days of annual leave. Leave requests need manager approval.',
    },
    {
      id: 'long',
      text:
        'Company handbook. ' +
        'Many unrelated words fill this long passage about nothing in particular. '.repeat(
          40,
        ) +
        'A refund is mentioned once.',
    },
  ];
  const index = new Bm25Index(
    docs.map((d) => ({ item: d.id, tokens: tokenize(d.text) })),
  );
  const top = (q: string, n = 3, allow?: (id: string) => boolean) =>
    index.search(tokenize(q), n, allow).map((r) => r.item);

  it('puts the best passage first', () => {
    expect(top('how do refunds work')[0]).toBe('refund');
    expect(top('how many days of annual leave')[0]).toBe('leave');
    expect(top('express delivery fee shipping')[0]).toBe('shipping');
  });

  it('ranks a focused passage above a long one that mentions the word once', () => {
    const r = top('refund');
    expect(r[0]).toBe('refund');
    expect(r).toContain('long');
  });

  it('matches word forms, and finds nothing for words that are not there', () => {
    expect(top('refunded')[0]).toBe('refund');
    expect(top('quantum entanglement')).toEqual([]);
    expect(top('')).toEqual([]);
  });

  it('respects the allowed set (this is how an agent is kept out of other collections)', () => {
    expect(top('refund', 3, (id) => id !== 'refund')).not.toContain('refund');
    expect(top('manager approval', 3, (id) => id === 'leave')).toEqual([
      'leave',
    ]);
  });

  it('copes with an empty index', () => {
    expect(new Bm25Index<string>([]).search(['x'])).toEqual([]);
  });
});
