import { Body, ConflictException, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { IsEmail, IsString, MinLength } from 'class-validator';
import bcrypt from 'bcryptjs';
import type { Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.js';
import { Auth, Public, type AuthContext } from '../common/auth.decorators.js';
import { COOKIE } from './auth.guard.js';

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

const slugify = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 40) || 'org';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly db: PrismaService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  private async startSession(res: Response, userId: string, organizationId: string) {
    const token = await this.jwt.signAsync({ sub: userId, org: organizationId });
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 7 * 24 * 3600 * 1000,
      path: '/',
    });
  }

  /** Creates a user and a new organization with that user as OWNER. */
  @Public()
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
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
    await this.startSession(res, user.id, orgId);
    return { ok: true };
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.db.user.findUnique({
      where: { email: dto.email.toLowerCase() },
      include: { memberships: { orderBy: { createdAt: 'asc' }, take: 1 } },
    });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash)) || !user.memberships.length)
      throw new UnauthorizedException('Invalid email or password');

    const orgId = user.memberships[0].organizationId;
    await this.audit.log({ organizationId: orgId, actorType: 'USER', actorId: user.id, action: 'auth.login', ip: req.ip });
    await this.startSession(res, user.id, orgId);
    return { ok: true };
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Res({ passthrough: true }) res: Response) {
    res.clearCookie(COOKIE, { path: '/' });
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
