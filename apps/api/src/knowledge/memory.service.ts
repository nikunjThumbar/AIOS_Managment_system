import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Bm25Index } from './bm25.js';
import { tokenize } from './text.js';

export const MEMORY_KINDS = ['fact', 'decision', 'preference'] as const;
export const MEMORY_SCOPES = ['company', 'agent'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MAX_MEMORY_CHARS = 600;
export const MAX_MEMORY_ITEMS = 5_000;
/** How many things one run may save: a runaway agent must not flood the memory. */
export const MAX_REMEMBER_PER_RUN = 5;

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export interface AgentRef {
  id: string;
  name: string;
}

/**
 * Shared memory. People and agents write short notes; people review them.
 * What an agent saves is "unverified" until a person confirms it, and other agents do not see
 * another agent's unverified notes: a note planted by one run cannot steer the rest of the company.
 */
@Injectable()
export class MemoryService {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(
    organizationId: string,
    f: {
      scope?: string;
      kind?: string;
      verified?: boolean;
      agentId?: string;
      q?: string;
      take?: number;
    },
  ) {
    const rows = await this.db.memoryItem.findMany({
      where: {
        organizationId,
        ...(f.scope && { scope: f.scope }),
        ...(f.kind && { kind: f.kind }),
        ...(f.verified !== undefined && { verified: f.verified }),
        ...(f.agentId && { agentId: f.agentId }),
      },
      orderBy: { updatedAt: 'desc' },
      take: 1_000,
    });
    const q = f.q ? tokenize(f.q) : [];
    const ranked = q.length
      ? new Bm25Index(
          rows.map((r) => ({ item: r, tokens: tokenize(r.content) })),
        )
          .search(q, 1_000)
          .map((r) => r.item)
      : rows;
    const agents = await this.db.agent.findMany({
      where: {
        organizationId,
        id: {
          in: [...new Set(rows.flatMap((r) => (r.agentId ? [r.agentId] : [])))],
        },
      },
      select: { id: true, name: true },
    });
    const names = new Map(agents.map((a) => [a.id, a.name]));
    return ranked
      .slice(0, Math.min(f.take ?? 200, 500))
      .map((r) => ({
        ...r,
        agentName: r.agentId ? (names.get(r.agentId) ?? null) : null,
      }));
  }

  private clean(content: string) {
    const text = content.replace(/\s+/g, ' ').trim();
    if (text.length < 5)
      throw new BadRequestException('Write at least a few words');
    if (text.length > MAX_MEMORY_CHARS)
      throw new BadRequestException(
        `Keep it short: at most ${MAX_MEMORY_CHARS} characters. Save one idea at a time.`,
      );
    return text;
  }

  private async checkRoom(organizationId: string) {
    if (
      (await this.db.memoryItem.count({ where: { organizationId } })) >=
      MAX_MEMORY_ITEMS
    )
      throw new BadRequestException(
        'The shared memory is full. Delete notes you no longer need.',
      );
  }

  private async checkAgent(organizationId: string, agentId: string) {
    if (
      !(await this.db.agent.findFirst({
        where: { id: agentId, organizationId },
        select: { id: true },
      }))
    )
      throw new BadRequestException('Unknown agent');
  }

  /** A person adds a note: it is verified from the start. */
  async create(
    organizationId: string,
    userId: string,
    input: {
      content: string;
      kind?: MemoryKind;
      scope?: MemoryScope;
      agentId?: string;
    },
  ) {
    const scope = input.scope ?? 'company';
    if (scope === 'agent') {
      if (!input.agentId)
        throw new BadRequestException('Choose which agent this note is for');
      await this.checkAgent(organizationId, input.agentId);
    }
    await this.checkRoom(organizationId);
    return this.db.memoryItem.create({
      data: {
        organizationId,
        scope,
        agentId: scope === 'agent' ? input.agentId : null,
        kind: input.kind ?? 'fact',
        content: this.clean(input.content),
        verified: true,
        source: 'person',
        createdById: userId,
      },
    });
  }

  /** An agent saves a note. Saving the same thing twice just returns the first note. */
  async remember(
    organizationId: string,
    agent: AgentRef,
    input: { content: string; kind?: MemoryKind; scope?: MemoryScope },
  ) {
    const content = this.clean(input.content);
    const scope = input.scope ?? 'agent';
    const same = (
      await this.db.memoryItem.findMany({
        where: {
          organizationId,
          scope,
          ...(scope === 'agent' ? { agentId: agent.id } : {}),
        },
        orderBy: { updatedAt: 'desc' },
        take: 300,
        select: { id: true, content: true, verified: true },
      })
    ).find((m) => squash(m.content) === squash(content));
    if (same)
      return { id: same.id, created: false, scope, verified: same.verified };
    await this.checkRoom(organizationId);
    const row = await this.db.memoryItem.create({
      data: {
        organizationId,
        scope,
        agentId: scope === 'agent' ? agent.id : null,
        kind: input.kind ?? 'fact',
        content,
        verified: false,
        source: 'agent',
        createdByAgentId: agent.id,
        createdByAgentName: agent.name,
      },
    });
    await this.audit.log({
      organizationId,
      actorType: 'AGENT',
      actorId: agent.id,
      action: 'memory.saved_by_agent',
      entityType: 'memory',
      entityId: row.id,
      meta: { scope, kind: row.kind, summary: content.slice(0, 120) },
    });
    return { id: row.id, created: true, scope, verified: false };
  }

  async update(
    organizationId: string,
    userId: string,
    id: string,
    patch: {
      content?: string;
      kind?: MemoryKind;
      verified?: boolean;
      scope?: MemoryScope;
      agentId?: string;
    },
  ) {
    const m = await this.db.memoryItem.findFirst({
      where: { id, organizationId },
    });
    if (!m) throw new NotFoundException('Memory note not found');
    const scope = patch.scope ?? (m.scope as MemoryScope);
    const agentId = scope === 'agent' ? (patch.agentId ?? m.agentId) : null;
    if (scope === 'agent') {
      if (!agentId)
        throw new BadRequestException('Choose which agent this note is for');
      await this.checkAgent(organizationId, agentId);
    }
    return this.db.memoryItem.update({
      where: { id },
      data: {
        ...(patch.content !== undefined && {
          content: this.clean(patch.content),
        }),
        ...(patch.kind && { kind: patch.kind }),
        ...(patch.verified !== undefined && { verified: patch.verified }),
        scope,
        agentId,
        updatedById: userId,
      },
    });
  }

  async delete(organizationId: string, id: string) {
    const m = await this.db.memoryItem.findFirst({
      where: { id, organizationId },
    });
    if (!m) throw new NotFoundException('Memory note not found');
    await this.db.memoryItem.delete({ where: { id } });
    return m;
  }

  /**
   * What an agent may recall: verified company notes, its own notes, and its own unverified company notes.
   * With a question, the best matches; without, the newest.
   */
  async recall(
    organizationId: string,
    agent: AgentRef,
    query?: string,
    limit = 8,
  ) {
    const rows = await this.db.memoryItem.findMany({
      where: {
        organizationId,
        OR: [
          { scope: 'company', verified: true },
          { scope: 'agent', agentId: agent.id },
          { scope: 'company', verified: false, createdByAgentId: agent.id },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });
    const q = query ? tokenize(query) : [];
    const chosen = q.length
      ? new Bm25Index(
          rows.map((r) => ({
            item: r,
            tokens: tokenize(`${r.kind} ${r.content}`),
          })),
        )
          .search(q, limit)
          .map((r) => r.item)
      : rows.slice(0, limit);
    return chosen.map((r) => ({
      id: r.id,
      kind: r.kind,
      content: r.content,
      scope: r.scope,
      verified: r.verified,
      savedBy:
        r.source === 'person'
          ? 'a person'
          : (r.createdByAgentName ?? 'an agent'),
      date: r.updatedAt.toISOString().slice(0, 10),
    }));
  }
}
