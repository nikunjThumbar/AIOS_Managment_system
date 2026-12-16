import { Controller, Get, Global, Injectable, Module, Query } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';

export interface AuditEntry {
  organizationId: string;
  actorType: 'USER' | 'AGENT' | 'SYSTEM';
  actorId?: string;
  action: string;
  entityType?: string;
  entityId?: string;
  meta?: Record<string, unknown>;
  ip?: string;
}

/** Append-only audit trail. Nothing in the app updates or deletes audit rows. */
@Injectable()
export class AuditService {
  constructor(private readonly db: PrismaService) {}

  log(entry: AuditEntry) {
    return this.db.auditLog.create({ data: { ...entry, meta: entry.meta as object | undefined } });
  }
}

@Controller('audit-logs')
export class AuditController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  @MinRole('ADMIN')
  list(@Auth() auth: AuthContext, @Query('take') take = '50') {
    return this.db.auditLog.findMany({
      where: { organizationId: auth.organizationId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Number(take) || 50, 200),
    });
  }
}

@Global()
@Module({ providers: [AuditService], controllers: [AuditController], exports: [AuditService] })
export class AuditModule {}
