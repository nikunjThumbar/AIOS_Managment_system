import { BadRequestException, Body, Controller, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { IsEmail, IsIn, IsOptional, IsString, MinLength } from 'class-validator';
import bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { hasRole, ROLES, type Role } from '../common/roles.js';

class AddMemberDto {
  @IsEmail() email: string;
  @IsIn(ROLES) role: Role;
  // Needed only when the email has no account yet (Phase 0 has no email invites).
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsString() @MinLength(8) password?: string;
}

class UpdateRoleDto {
  @IsIn(ROLES) role: Role;
}

@Controller('organization')
export class OrgsController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('members')
  members(@Auth() auth: AuthContext) {
    return this.db.membership.findMany({
      where: { organizationId: auth.organizationId },
      select: { id: true, role: true, createdAt: true, user: { select: { id: true, name: true, email: true } } },
      orderBy: { createdAt: 'asc' },
    });
  }

  @Post('members')
  @MinRole('ADMIN')
  async addMember(@Auth() auth: AuthContext, @Body() dto: AddMemberDto) {
    if (dto.role === 'OWNER' && auth.role !== 'OWNER') throw new BadRequestException('Only an owner can add owners');
    const email = dto.email.toLowerCase();
    let user = await this.db.user.findUnique({ where: { email } });
    if (!user) {
      if (!dto.name || !dto.password) throw new BadRequestException('New users need a name and password');
      user = await this.db.user.create({ data: { email, name: dto.name, passwordHash: await bcrypt.hash(dto.password, 12) } });
    }
    const exists = await this.db.membership.findUnique({
      where: { userId_organizationId: { userId: user.id, organizationId: auth.organizationId } },
    });
    if (exists) throw new BadRequestException('Already a member');

    const membership = await this.db.membership.create({
      data: { userId: user.id, organizationId: auth.organizationId, role: dto.role },
    });
    await this.audit.log({
      organizationId: auth.organizationId, actorType: 'USER', actorId: auth.userId,
      action: 'org.member.added', entityType: 'membership', entityId: membership.id, meta: { email, role: dto.role },
    });
    return membership;
  }

  @Patch('members/:id')
  @MinRole('ADMIN')
  async updateRole(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: UpdateRoleDto) {
    const m = await this.db.membership.findFirst({ where: { id, organizationId: auth.organizationId } });
    if (!m) throw new NotFoundException();
    if ((m.role === 'OWNER' || dto.role === 'OWNER') && auth.role !== 'OWNER')
      throw new BadRequestException('Only an owner can change owner roles');
    if (m.role === 'OWNER' && !hasRole(dto.role, 'OWNER')) {
      const owners = await this.db.membership.count({ where: { organizationId: auth.organizationId, role: 'OWNER' } });
      if (owners <= 1) throw new BadRequestException('An organization needs at least one owner');
    }
    const updated = await this.db.membership.update({ where: { id }, data: { role: dto.role } });
    await this.audit.log({
      organizationId: auth.organizationId, actorType: 'USER', actorId: auth.userId,
      action: 'org.member.role_changed', entityType: 'membership', entityId: id, meta: { from: m.role, to: dto.role },
    });
    return updated;
  }
}
