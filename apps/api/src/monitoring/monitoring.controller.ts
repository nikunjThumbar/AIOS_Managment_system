import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { MonitoringService } from './monitoring.service.js';
import { AlertMailer } from './alert-mailer.js';

class BudgetDto {
  /** null removes the budget */
  @IsOptional() @IsNumber() @Min(0.01) @Max(10_000_000) monthlyBudgetUsd:
    number | null;
  /** Also refuse new agent runs once the budget is used up. */
  @IsOptional() @IsBoolean() hardStop?: boolean;
}
class AlertSettingsDto {
  @IsBoolean() emails: boolean;
}
class RatingDto {
  @IsIn([1, -1, 0]) rating: 1 | -1 | 0;
}

@Controller()
export class MonitoringController {
  constructor(
    private readonly monitoring: MonitoringService,
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly mailer: AlertMailer,
  ) {}

  @Get('monitoring/overview')
  overview(@Auth() auth: AuthContext, @Query('days') days = '14') {
    const n = Math.round(Number(days));
    if (!Number.isFinite(n) || n < 1 || n > 90)
      throw new BadRequestException('days must be between 1 and 90');
    return this.monitoring.overview(auth.organizationId, n);
  }

  @Get('monitoring/alerts')
  alerts(@Auth() auth: AuthContext) {
    return this.monitoring.alerts(auth.organizationId);
  }

  @Get('monitoring/alert-settings')
  async alertSettings(@Auth() auth: AuthContext) {
    const org = await this.db.organization.findUniqueOrThrow({
      where: { id: auth.organizationId },
      select: { alertEmails: true },
    });
    return {
      emails: org.alertEmails,
      emailServerConfigured: !!process.env.SMTP_URL,
    };
  }

  @Put('monitoring/alert-settings')
  @MinRole('ADMIN')
  async setAlertSettings(
    @Auth() auth: AuthContext,
    @Body() dto: AlertSettingsDto,
  ) {
    await this.db.organization.update({
      where: { id: auth.organizationId },
      data: { alertEmails: dto.emails },
    });
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'alerts.emails_set',
      entityType: 'organization',
      entityId: auth.organizationId,
      meta: { emails: dto.emails },
    });
    return {
      emails: dto.emails,
      emailServerConfigured: !!process.env.SMTP_URL,
    };
  }

  /** Sends any new alerts by email now (otherwise this happens every 10 minutes). */
  @Post('monitoring/alerts/send')
  @MinRole('ADMIN')
  sendNow(@Auth() auth: AuthContext) {
    return this.mailer.check(auth.organizationId);
  }

  @Get('cost/budget')
  budget(@Auth() auth: AuthContext) {
    return this.monitoring.budget(auth.organizationId);
  }

  @Put('cost/budget')
  @MinRole('ADMIN')
  async setBudget(@Auth() auth: AuthContext, @Body() dto: BudgetDto) {
    const value = dto.monthlyBudgetUsd ?? null;
    const result = await this.monitoring.setBudget(
      auth.organizationId,
      value,
      dto.hardStop,
    );
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'cost.budget_set',
      entityType: 'organization',
      entityId: auth.organizationId,
      meta: { monthlyBudgetUsd: value, hardStop: dto.hardStop },
    });
    return result;
  }

  /** Thumbs up (1), thumbs down (-1), or clear (0) on an assistant reply. */
  @Post('conversations/messages/:id/rating')
  @MinRole('OPERATOR')
  async rate(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: RatingDto,
  ) {
    const msg = await this.db.conversationMessage.findFirst({
      where: {
        id,
        role: 'assistant',
        conversation: { organizationId: auth.organizationId },
      },
      select: { id: true, conversation: { select: { agentId: true } } },
    });
    if (!msg) throw new NotFoundException('Reply not found');
    await this.db.conversationMessage.update({
      where: { id },
      data:
        dto.rating === 0
          ? { rating: null, ratedById: null, ratedAt: null }
          : { rating: dto.rating, ratedById: auth.userId, ratedAt: new Date() },
    });
    return { ok: true, rating: dto.rating === 0 ? null : dto.rating };
  }
}
