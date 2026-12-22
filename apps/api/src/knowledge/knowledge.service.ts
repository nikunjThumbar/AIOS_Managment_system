import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Bm25Index } from './bm25.js';
import { chunkText, tokenize } from './text.js';

/** Limits that keep one workspace from filling the database or slowing every search. */
export const MAX_DOCUMENTS_PER_COLLECTION = 500;
export const MAX_CHUNKS_PER_ORGANIZATION = 60_000;

export interface Passage {
  chunkId: string;
  documentId: string;
  documentTitle: string;
  collectionId: string;
  collectionName: string;
  position: number;
  text: string;
  score: number;
}

type Indexed = Omit<Passage, 'score'>;

export interface NewDocument {
  title: string;
  text: string;
  fileName?: string;
  mediaType?: string;
  sizeBytes: number;
  source: 'file' | 'text' | 'url';
  sourceUrl?: string;
}

/**
 * The company knowledge base: collections of documents, cut into passages that agents can search.
 * Search is BM25 over an in-memory index per workspace, rebuilt when documents change.
 */
@Injectable()
export class KnowledgeService {
  private readonly indexes = new Map<string, Promise<Bm25Index<Indexed>>>();

  constructor(private readonly db: PrismaService) {}

  invalidate(organizationId: string) {
    this.indexes.delete(organizationId);
  }

  private index(organizationId: string) {
    let built = this.indexes.get(organizationId);
    if (!built) {
      built = this.build(organizationId);
      this.indexes.set(organizationId, built);
      built.catch(() => this.indexes.delete(organizationId));
    }
    return built;
  }

  private async build(organizationId: string) {
    const [chunks, documents, collections] = await Promise.all([
      this.db.knowledgeChunk.findMany({
        where: { organizationId },
        select: {
          id: true,
          documentId: true,
          collectionId: true,
          position: true,
          text: true,
        },
      }),
      this.db.knowledgeDocument.findMany({
        where: { organizationId },
        select: { id: true, title: true },
      }),
      this.db.knowledgeCollection.findMany({
        where: { organizationId },
        select: { id: true, name: true },
      }),
    ]);
    const titles = new Map(documents.map((d) => [d.id, d.title]));
    const names = new Map(collections.map((c) => [c.id, c.name]));
    return new Bm25Index<Indexed>(
      chunks.map((c) => {
        const documentTitle = titles.get(c.documentId) ?? '';
        const title = tokenize(documentTitle);
        return {
          item: {
            chunkId: c.id,
            documentId: c.documentId,
            documentTitle,
            collectionId: c.collectionId,
            collectionName: names.get(c.collectionId) ?? '',
            position: c.position,
            text: c.text,
          },
          // A word in the title counts extra: a question about "refunds" should find the Refund policy.
          tokens: [...title, ...title, ...tokenize(c.text)],
        };
      }),
    );
  }

  /** Best matching passages. `collectionIds` limits the search (this is how an agent is kept to its own collections). */
  async search(
    organizationId: string,
    query: string,
    opts: { collectionIds?: string[]; limit?: number } = {},
  ): Promise<Passage[]> {
    const tokens = tokenize(query);
    if (!tokens.length) return [];
    const allowed = opts.collectionIds ? new Set(opts.collectionIds) : null;
    const index = await this.index(organizationId);
    return index
      .search(
        tokens,
        opts.limit ?? 5,
        allowed ? (c) => allowed.has(c.collectionId) : undefined,
      )
      .map((r) => ({ ...r.item, score: Math.round(r.score * 100) / 100 }));
  }

  // ----- collections -----

  async listCollections(organizationId: string) {
    const [collections, counts] = await Promise.all([
      this.db.knowledgeCollection.findMany({
        where: { organizationId },
        orderBy: { name: 'asc' },
        include: { _count: { select: { documents: true } } },
      }),
      this.db.knowledgeChunk.groupBy({
        by: ['collectionId'],
        where: { organizationId },
        _count: { _all: true },
      }),
    ]);
    const chunks = new Map(counts.map((c) => [c.collectionId, c._count._all]));
    return collections.map(({ _count, ...c }) => ({
      ...c,
      documentCount: _count.documents,
      chunkCount: chunks.get(c.id) ?? 0,
    }));
  }

  /** The collections (with names) among `ids` that exist in this workspace. */
  collectionsFor(organizationId: string, ids: string[]) {
    return ids.length
      ? this.db.knowledgeCollection.findMany({
          where: { organizationId, id: { in: ids } },
          select: { id: true, name: true, description: true },
          orderBy: { name: 'asc' },
        })
      : Promise.resolve([]);
  }

  async createCollection(
    organizationId: string,
    userId: string,
    name: string,
    description?: string,
  ) {
    if (
      await this.db.knowledgeCollection.findFirst({
        where: { organizationId, name },
      })
    )
      throw new ConflictException('A collection with that name already exists');
    return this.db.knowledgeCollection.create({
      data: { organizationId, name, description, createdById: userId },
    });
  }

  async collection(organizationId: string, id: string) {
    const c = await this.db.knowledgeCollection.findFirst({
      where: { id, organizationId },
    });
    if (!c) throw new NotFoundException('Collection not found');
    return c;
  }

  async updateCollection(
    organizationId: string,
    id: string,
    data: { name?: string; description?: string },
  ) {
    await this.collection(organizationId, id);
    if (
      data.name &&
      (await this.db.knowledgeCollection.findFirst({
        where: { organizationId, name: data.name, id: { not: id } },
      }))
    )
      throw new ConflictException('A collection with that name already exists');
    const updated = await this.db.knowledgeCollection.update({
      where: { id },
      data,
    });
    this.invalidate(organizationId); // passages carry the collection name
    return updated;
  }

  async deleteCollection(organizationId: string, id: string) {
    const c = await this.collection(organizationId, id);
    await this.db.knowledgeCollection.delete({ where: { id } }); // its documents and passages go with it
    this.invalidate(organizationId);
    return c;
  }

  // ----- documents -----

  documents(organizationId: string, collectionId: string) {
    return this.db.knowledgeDocument.findMany({
      where: { organizationId, collectionId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async addDocument(
    organizationId: string,
    userId: string,
    collectionId: string,
    doc: NewDocument,
  ) {
    await this.collection(organizationId, collectionId);
    const chunks = chunkText(doc.text);
    if (!chunks.length)
      throw new BadRequestException('There is no text to add');
    if (
      (await this.db.knowledgeDocument.count({ where: { collectionId } })) >=
      MAX_DOCUMENTS_PER_COLLECTION
    )
      throw new BadRequestException(
        `A collection holds at most ${MAX_DOCUMENTS_PER_COLLECTION} documents. Make another collection.`,
      );
    if (
      (await this.db.knowledgeChunk.count({ where: { organizationId } })) +
        chunks.length >
      MAX_CHUNKS_PER_ORGANIZATION
    )
      throw new BadRequestException(
        'The knowledge base is full. Delete documents you no longer need.',
      );
    const created = await this.db.knowledgeDocument.create({
      data: {
        organizationId,
        collectionId,
        title: doc.title,
        fileName: doc.fileName,
        source: doc.source,
        sourceUrl: doc.sourceUrl,
        mediaType: doc.mediaType,
        sizeBytes: doc.sizeBytes,
        charCount: doc.text.length,
        chunkCount: chunks.length,
        createdById: userId,
        chunks: {
          create: chunks.map((text, position) => ({
            organizationId,
            collectionId,
            position,
            text,
          })),
        },
      },
    });
    this.invalidate(organizationId);
    return created;
  }

  /** A document with its first passages, so a person can see what the agents will see. */
  async document(organizationId: string, id: string, preview = 8) {
    const d = await this.db.knowledgeDocument.findFirst({
      where: { id, organizationId },
      include: {
        chunks: {
          orderBy: { position: 'asc' },
          take: preview,
          select: { id: true, position: true, text: true },
        },
        collection: { select: { name: true } },
      },
    });
    if (!d) throw new NotFoundException('Document not found');
    return d;
  }

  async deleteDocument(organizationId: string, id: string) {
    const d = await this.db.knowledgeDocument.findFirst({
      where: { id, organizationId },
    });
    if (!d) throw new NotFoundException('Document not found');
    await this.db.knowledgeDocument.delete({ where: { id } });
    this.invalidate(organizationId);
    return d;
  }
}
