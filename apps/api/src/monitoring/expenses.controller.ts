import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  IsBoolean,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  PERIODS,
  costInMonth,
  monthlyEquivalent,
  type Period,
} from './expenses.js';

class ExpenseDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsOptional() @IsString() @MaxLength(80) vendor?: string;
  @IsNumber() @Min(0.01) @Max(10_000_000) amountUsd: number;
  @IsIn(PERIODS) period: Period;
  @IsOptional() @IsDateString() startedAt?: string;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
}
class UpdateExpenseDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(80) name?: string;
  @IsOptional() @IsString() @MaxLength(80) vendor?: string;
  @IsOptional() @IsNumber() @Min(0.01) @Max(10_000_000) amountUsd?: number;
  @IsOptional() @IsIn(PERIODS) period?: Period;
  @IsOptional() @IsDateString() startedAt?: string;
  @IsOptional() @IsString() @MaxLength(300) notes?: string;
  @IsOptional() @IsBoolean() active?: boolean;
}

/** Subscriptions, licences and one-off purchases, so total spend is more than model calls. */
@Controller('cost/expenses')
export class ExpensesController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private log(
    auth: AuthContext,
    action: string,
    id: string,
    meta: Record<string, unknown>,
  ) {
    return this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action,
      entityType: 'expense',
      entityId: id,
      meta,
    });
  }

  @Get()
  async list(@Auth() auth: AuthContext) {
    const items = await this.db.expense.findMany({
      where: { organizationId: auth.organizationId },
      orderBy: [{ active: 'desc' }, { name: 'asc' }],
    });
    const now = new Date();
    const start = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const calls = await this.db.modelCall.aggregate({
      where: { organizationId: auth.organizationId, createdAt: { gte: start } },
      _sum: { costUsd: true },
    });
    const thisMonthSubscriptionsUsd = items.reduce(
      (s, e) => s + costInMonth(e, now),
      0,
    );
    const modelUsageUsd = calls._sum.costUsd ?? 0;
    return {
      items: items.map((e) => ({
        ...e,
        monthlyEquivalentUsd: monthlyEquivalent(e),
        thisMonthUsd: costInMonth(e, now),
      })),
      monthlyRecurringUsd: items.reduce((s, e) => s + monthlyEquivalent(e), 0),
      thisMonthSubscriptionsUsd,
      modelUsageUsd,
      totalThisMonthUsd: thisMonthSubscriptionsUsd + modelUsageUsd,
    };
  }

  @Post()
  @MinRole('ADMIN')
  async create(@Auth() auth: AuthContext, @Body() dto: ExpenseDto) {
    const e = await this.db.expense.create({
      data: {
        organizationId: auth.organizationId,
        createdById: auth.userId,
        name: dto.name.trim(),
        vendor: dto.vendor?.trim() || null,
        amountUsd: dto.amountUsd,
        period: dto.period,
        startedAt: dto.startedAt ? new Date(dto.startedAt) : new Date(),
        notes: dto.notes?.trim() || null,
      },
    });
    await this.log(auth, 'expense.created', e.id, {
      name: e.name,
      amountUsd: e.amountUsd,
      period: e.period,
    });
    return e;
  }

  @Patch(':id')
  @MinRole('ADMIN')
  async update(
    @Auth() auth: AuthContext,
    @Param('id') id: string,
    @Body() dto: UpdateExpenseDto,
  ) {
    const found = await this.db.expense.findFirst({
      where: { id, organizationId: auth.organizationId },
    });
    if (!found) throw new NotFoundException('Expense not found');
    const e = await this.db.expense.update({
      where: { id },
      data: {
        name: dto.name?.trim(),
        vendor:
          dto.vendor === undefined ? undefined : dto.vendor.trim() || null,
        amountUsd: dto.amountUsd,
        period: dto.period,
        startedAt: dto.startedAt ? new Date(dto.startedAt) : undefined,
        notes: dto.notes === undefined ? undefined : dto.notes.trim() || null,
        active: dto.active,
      },
    });
    await this.log(auth, 'expense.updated', id, { name: e.name });
    return e;
  }

  @Delete(':id')
  @MinRole('ADMIN')
  async remove(@Auth() auth: AuthContext, @Param('id') id: string) {
    const found = await this.db.expense.findFirst({
      where: { id, organizationId: auth.organizationId },
    });
    if (!found) throw new NotFoundException('Expense not found');
    await this.db.expense.delete({ where: { id } });
    await this.log(auth, 'expense.deleted', id, { name: found.name });
    return { ok: true };
  }
}
