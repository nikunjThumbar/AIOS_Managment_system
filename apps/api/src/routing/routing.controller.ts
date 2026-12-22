import { Body, Controller, Get, Put } from '@nestjs/common';
import { IsIn } from 'class-validator';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { ROUTING_MODES, type RoutingMode } from './ranking.js';
import { RoutingService } from './routing.service.js';

class ModeDto {
  @IsIn(ROUTING_MODES) mode: RoutingMode;
}

@Controller('routing')
export class RoutingController {
  constructor(
    private readonly routing: RoutingService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  overview(@Auth() auth: AuthContext) {
    return this.routing.overview(auth.organizationId);
  }

  @Put('mode')
  @MinRole('ADMIN')
  async setMode(@Auth() auth: AuthContext, @Body() dto: ModeDto) {
    await this.routing.setMode(auth.organizationId, dto.mode);
    await this.audit.log({
      organizationId: auth.organizationId,
      actorType: 'USER',
      actorId: auth.userId,
      action: 'routing.mode_set',
      entityType: 'organization',
      entityId: auth.organizationId,
      meta: { mode: dto.mode },
    });
    return this.routing.overview(auth.organizationId);
  }
}
