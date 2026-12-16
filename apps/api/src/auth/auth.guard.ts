import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service.js';
import { PUBLIC_KEY, ROLE_KEY } from '../common/auth.decorators.js';
import { hasRole, type Role } from '../common/roles.js';

export const COOKIE = 'aios_token';

/** Global guard: verifies the session cookie, loads the current role, enforces @MinRole. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly db: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext) {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;

    const req = ctx.switchToHttp().getRequest();
    const token = req.cookies?.[COOKIE];
    if (!token) throw new UnauthorizedException();

    let payload: { sub: string; org: string };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException();
    }

    // Role is read per request so role changes and removals apply immediately.
    const membership = await this.db.membership.findUnique({
      where: { userId_organizationId: { userId: payload.sub, organizationId: payload.org } },
    });
    if (!membership) throw new UnauthorizedException();

    req.auth = { userId: payload.sub, organizationId: payload.org, role: membership.role as Role };

    const minRole = this.reflector.getAllAndOverride<Role>(ROLE_KEY, targets);
    if (minRole && !hasRole(membership.role, minRole)) throw new ForbiddenException('Insufficient role');
    return true;
  }
}
