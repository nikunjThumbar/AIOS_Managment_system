import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { IsEmail, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, MinRole, type AuthContext } from '../common/auth.decorators.js';
import { hasRole, ROLES, type Role } from '../common/roles.js';
import { loginLimiter } from '../auth/login-limiter.js';
import { RunRegistry } from '../control/runs.js';

class AddMemberDto {
  @IsEmail() email: string;
  @IsIn(ROLES) role: Role;
  // Needed only when the email has no account yet (Phase 0 has no email invites).
  @IsOptional() @IsString() @MinLength(2) name?: string;
  @IsOptional() @IsString() @MinLength(8) password?: string;
}

class ResetPasswordDto {
  @IsString() @MinLength(8) @MaxLength(200) password: string;
}

class UpdateRoleDto {
  @IsIn(ROLES) role: Role;
}

@Controller('organization')
export class OrgsController {
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditService,
    private readonly runs: RunRegistry,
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

  /** An administrator sets a new password for a colleague who forgot theirs. The colleague is signed out everywhere. */
  @Post('members/:id/reset-password')
  @MinRole('ADMIN')
  async resetPassword(@Auth() auth: AuthContext, @Param('id') id: string, @Body() dto: ResetPasswordDto) {
    const m = await this.db.membership.findFirst({ where: { id, organizationId: auth.organizationId }, include: { user: true } });
    if (!m) throw new NotFoundException();
    if (m.userId === auth.userId) throw new BadRequestException('Use "Change my password" for your own account');
    if (m.role === 'OWNER' && auth.role !== 'OWNER') throw new BadRequestException('Only an owner can reset an owner\'s password');
    // Accounts are shared across organizations, so an administrator must not be able to take over someone else's account.
    const elsewhere = await this.db.membership.count({ where: { userId: m.userId, organizationId: { not: auth.organizationId } } });
    if (elsewhere) throw new ForbiddenException('This person also belongs to another organization, so only they can change their password.');
    await this.db.user.update({
      where: { id: m.userId },
      data: { passwordHash: await bcrypt.hash(dto.password, 12), passwordChangedAt: new Date(Math.floor(Date.now() / 1000) * 1000) },
    });
    loginLimiter.success(m.user.email.toLowerCase());
    await this.db.apiToken.updateMany({ where: { userId: m.userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.log({
      organizationId: auth.organizationId, actorType: 'USER', actorId: auth.userId,
      action: 'org.member.password_reset', entityType: 'membership', entityId: id, meta: { email: m.user.email },
    });
    return { ok: true };
  }

  /** Takes a colleague's access away at once: their session stops working and their running agents are stopped. */
  @Delete('members/:id')
  @MinRole('ADMIN')
  async removeMember(@Auth() auth: AuthContext, @Param('id') id: string) {
    const m = await this.db.membership.findFirst({ where: { id, organizationId: auth.organizationId }, include: { user: true } });
    if (!m) throw new NotFoundException();
    if (m.userId === auth.userId) throw new BadRequestException('You cannot remove yourself. Ask another administrator.');
    if (m.role === 'OWNER') {
      if (auth.role !== 'OWNER') throw new BadRequestException('Only an owner can remove an owner');
      const owners = await this.db.membership.count({ where: { organizationId: auth.organizationId, role: 'OWNER' } });
      if (owners <= 1) throw new BadRequestException('An organization needs at least one owner');
    }
    await this.db.membership.delete({ where: { id } });
    await this.db.apiToken.updateMany({ where: { userId: m.userId, organizationId: auth.organizationId, revokedAt: null }, data: { revokedAt: new Date() } });
    const stopped = this.runs.stopUser(auth.organizationId, m.userId, 'The person who started this run was removed');
    await this.audit.log({
      organizationId: auth.organizationId, actorType: 'USER', actorId: auth.userId,
      action: 'org.member.removed', entityType: 'membership', entityId: id, meta: { email: m.user.email, role: m.role, runsStopped: stopped },
    });
    return { ok: true };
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
