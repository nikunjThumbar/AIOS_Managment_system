import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, Public, type AuthContext } from '../common/auth.decorators.js';
import { COOKIE } from './auth.guard.js';
import { loginLimiter } from './login-limiter.js';

class RegisterDto {
  @IsString() @MinLength(2) name: string;
  @IsEmail() email: string;
  @IsString() @MinLength(8) password: string;
  @IsString() @MinLength(2) organizationName: string;
}

class LoginDto {
  @IsEmail() email: string;
  @IsString() password: string;
}

class ChangePasswordDto {
  @IsString() currentPassword: string;
  @IsString() @MinLength(8) @MaxLength(200) newPassword: string;
}

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 40) || 'org';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Registration is open only while nobody has registered yet (first-run setup), or when ALLOW_REGISTRATION=true.
   * After that, administrators add colleagues in Settings.
   */
  private async registrationOpen() {
    return process.env.ALLOW_REGISTRATION === 'true' || (await this.db.user.count()) === 0;
  }

  @Public()
  @Get('status')
  async status() {
    return { registrationOpen: await this.registrationOpen() };
  }

  private async startSession(req: Request, res: Response, userId: string, organizationId: string) {
    const token = await this.jwt.signAsync({ sub: userId, org: organizationId });
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      // Secure cookies need HTTPS. Detect it (behind a proxy via X-Forwarded-Proto), or force with COOKIE_SECURE=true/false.
      secure: process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : req.secure,
      maxAge: 7 * 24 * 3600 * 1000,
      path: '/',
    });
  }

  /** Creates a user and a new organization with that user as OWNER. */
  @Public()
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    if (!(await this.registrationOpen()))
      throw new ForbiddenException('Registration is closed. Ask an administrator of your workspace to add you.');
    const email = dto.email.toLowerCase();
    if (await this.db.user.findUnique({ where: { email } })) throw new ConflictException('Email already registered');

    const slug = `${slugify(dto.organizationName)}-${Math.random().toString(36).slice(2, 7)}`;
    const user = await this.db.user.create({
      data: {
        email,
        name: dto.name,
        passwordHash: await bcrypt.hash(dto.password, 12),
        memberships: {
          create: { role: 'OWNER', organization: { create: { name: dto.organizationName, slug } } },
        },
      },
      include: { memberships: true },
    });
    const orgId = user.memberships[0].organizationId;
    await this.audit.log({ organizationId: orgId, actorType: 'USER', actorId: user.id, action: 'auth.register', ip: req.ip });
    await this.startSession(req, res, user.id, orgId);
    return { ok: true };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const email = dto.email.toLowerCase();
    loginLimiter.check(email);
    const user = await this.db.user.findUnique({
      where: { email },
      include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash)) || !user.memberships.length) {
      const locked = loginLimiter.fail(email);
      // Failed attempts on real accounts are visible to administrators in the audit log.
      if (user?.memberships.length)
        await this.audit.log({
          organizationId: user.memberships[0].organizationId, actorType: 'USER', actorId: user.id,
          action: locked ? 'auth.login_locked' : 'auth.login_failed', ip: req.ip,
        });
      throw new UnauthorizedException('Invalid email or password');
    }
    loginLimiter.success(email);

    const orgId = user.memberships[0].organizationId;
    await this.audit.log({ organizationId: orgId, actorType: 'USER', actorId: user.id, action: 'auth.login', ip: req.ip });
    await this.startSession(req, res, user.id, orgId);
    return { ok: true };
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  }

  /** Changes your own password. Other devices are signed out; this one stays signed in. */
  @Post('change-password')
  @HttpCode(200)
  async changePassword(
    @Auth() auth: AuthContext,
    @Body() dto: ChangePasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const key = `pw:${auth.userId}`;
    loginLimiter.check(key);
    const user = await this.db.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (!(await bcrypt.compare(dto.currentPassword, user.passwordHash))) {
      loginLimiter.fail(key);
      throw new BadRequestException('Your current password is not right');
    }
    if (dto.newPassword === dto.currentPassword) throw new BadRequestException('Choose a password you have not used just now');
    loginLimiter.success(key);
    // Rounded down to the second, so the new session below (issued in the same second) stays valid.
    const changedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
    await this.db.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(dto.newPassword, 12), passwordChangedAt: changedAt } });
    // Browser extensions are signed out too: create a new token after changing the password.
    await this.db.apiToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.log({ organizationId: auth.organizationId, actorType: 'USER', actorId: user.id, action: 'auth.password_changed', ip: req.ip });
    await this.startSession(req, res, user.id, auth.organizationId);
    return { ok: true };
  }

  @Get('me')
  async me(@Auth() auth: AuthContext) {
    const [user, organization] = await Promise.all([
      this.db.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { id: true, name: true, email: true } }),
      this.db.organization.findUniqueOrThrow({ where: { id: auth.organizationId }, select: { id: true, name: true, slug: true } }),
    ]);
    return { user, organization, role: auth.role };
  }
}
