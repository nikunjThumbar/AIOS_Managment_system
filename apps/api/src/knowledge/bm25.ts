/**
 * BM25: the classic way search engines rank passages by how well they match the words of a question.
 * Rare words count for more than common ones, and a word repeated in a short passage counts for more than in a long one.
 * It runs entirely in this program: no documents are sent to anybody, and it needs no AI model.
 */

const K1 = 1.5;
const B = 0.75;

export interface Scored<T> {
  item: T;
  score: number;
}

interface Entry<T> {
  item: T;
  tf: Map<string, number>;
  length: number;
}

export class Bm25Index<T> {
  private readonly entries: Entry<T>[] = [];
  private readonly df = new Map<string, number>();
  private readonly avgLength: number;

  constructor(docs: { item: T; tokens: string[] }[]) {
    let total = 0;
    for (const { item, tokens } of docs) {
      const tf = new Map<string, number>();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
      this.entries.push({ item, tf, length: tokens.length });
      total += tokens.length;
    }
    this.avgLength = this.entries.length ? total / this.entries.length || 1 : 1;
  }

  get size() {
    return this.entries.length;
  }

  /** Best matches first. `allow` limits which items may be returned (for example, the collections an agent may search). */
  search(
    queryTokens: string[],
    limit = 5,
    allow?: (item: T) => boolean,
  ): Scored<T>[] {
    const terms = [...new Set(queryTokens)].filter((t) => this.df.has(t));
    if (!terms.length || !this.entries.length) return [];
    const n = this.entries.length;
    const idf = new Map(
      terms.map((t) => [
        t,
        Math.log(1 + (n - this.df.get(t)! + 0.5) / (this.df.get(t)! + 0.5)),
      ]),
    );
    const scored: Scored<T>[] = [];
    for (const e of this.entries) {
      if (allow && !allow(e.item)) continue;
      let score = 0;
      for (const t of terms) {
        const f = e.tf.get(t);
        if (!f) continue;
        score +=
          idf.get(t)! *
          ((f * (K1 + 1)) /
            (f + K1 * (1 - B + (B * e.length) / this.avgLength)));
      }
      if (score > 0) scored.push({ item: e.item, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit);
  }
}
