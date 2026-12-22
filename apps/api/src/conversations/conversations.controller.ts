import { Controller, Delete, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, type AuthContext } from '../common/auth.decorators.js';

/** Saved chats. Each user sees only the conversations they started. */
@Controller('conversations')
export class ConversationsController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private mine(auth: AuthContext) {
    return { organizationId: auth.organizationId, userId: auth.userId };
  }

  /** Recent conversations, optionally for one agent. */
  @Get()
  list(@Auth() auth: AuthContext, @Query('agentId') agentId?: string, @Query('take') take = '50') {
    return this.db.conversation.findMany({
      where: { ...this.mine(auth), ...(agentId && { agentId }) },
      orderBy: { updatedAt: 'desc' },
      take: Math.min(Number(take) || 50, 200),
      select: {
        id: true, title: true, updatedAt: true, agentId: true,
        agent: { select: { name: true } },
        _count: { select: { messages: true } },
      },
    });
  }

  @Get(':id')
  async get(@Auth() auth: AuthContext, @Param('id') id: string) {
    const c = await this.db.conversation.findFirst({
      where: { id, ...this.mine(auth) },
      include: {
        agent: { select: { id: true, name: true } },
        messages: { orderBy: { createdAt: 'asc' }, select: { id: true, role: true, content: true, meta: true, attachments: true, rating: true, createdAt: true } },
      },
    });
    if (!c) throw new NotFoundException('Conversation not found');
    return c;
  }

  @Delete(':id')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    const c = await this.db.conversation.findFirst({ where: { id, ...this.mine(auth) } });
    if (!c) throw new NotFoundException('Conversation not found');
    await this.db.conversation.delete({ where: { id } });
    await this.audit.log({
      organizationId: auth.organizationId, actorType: 'USER', actorId: auth.userId,
      action: 'conversation.deleted', entityType: 'conversation', entityId: id, meta: { agentId: c.agentId },
    });
    return { ok: true };
  }
}
