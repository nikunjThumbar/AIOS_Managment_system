import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { hashToken, isExtensionRoute, TOKEN_PREFIX } from './tokens.js';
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
    if (!token) {
      // No browser session: a personal access token (browser extension) may be used instead.
      const bearer = /^Bearer (aios_[A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization ?? '')?.[1];
      if (bearer) return this.viaToken(req, bearer, targets);
      throw new UnauthorizedException();
    }

    let payload: { sub: string; org: string; iat?: number };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw new UnauthorizedException();
    }

    // Role is read per request so role changes and removals apply immediately.
    const membership = await this.db.membership.findUnique({
      where: { userId_organizationId: { userId: payload.sub, organizationId: payload.org } },
      include: { user: { select: { passwordChangedAt: true } } },
    });
    if (!membership) throw new UnauthorizedException();
    // A password change or reset signs out every session that started before it.
    const changedAt = membership.user.passwordChangedAt;
    if (changedAt && (payload.iat ?? 0) * 1000 < changedAt.getTime()) throw new UnauthorizedException();

    req.auth = { userId: payload.sub, organizationId: payload.org, role: membership.role as Role };

    const minRole = this.reflector.getAllAndOverride<Role>(ROLE_KEY, targets);
    if (minRole && !hasRole(membership.role, minRole)) throw new ForbiddenException('Insufficient role');
    return true;
  }

  private async viaToken(req: { method: string; path: string; auth?: unknown }, bearer: string, targets: unknown[]) {
    const t = await this.db.apiToken.findUnique({ where: { tokenHash: hashToken(bearer) } });
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt.getTime() < Date.now())) throw new UnauthorizedException();
    // The token's owner must still belong to the workspace, with their current role.
    const membership = await this.db.membership.findUnique({
      where: { userId_organizationId: { userId: t.userId, organizationId: t.organizationId } },
    });
    if (!membership) throw new UnauthorizedException();
    if (!isExtensionRoute(req.method, req.path)) throw new ForbiddenException('This token cannot do that. Use the AIOS web app.');

    req.auth = { userId: t.userId, organizationId: t.organizationId, role: membership.role as Role };
    // "Last used" is for people to spot stale tokens; once a minute is plenty.
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000)
      void this.db.apiToken.update({ where: { id: t.id }, data: { lastUsedAt: new Date() } }).catch(() => {});

    const minRole = this.reflector.getAllAndOverride<Role>(ROLE_KEY, targets as never);
    if (minRole && !hasRole(membership.role, minRole)) throw new ForbiddenException('Insufficient role');
    return true;
  }
}
