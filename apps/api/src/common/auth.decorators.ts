import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Role } from './roles.js';

export interface AuthContext {
  userId: string;
  organizationId: string;
  role: Role;
}

export const PUBLIC_KEY = 'isPublic';
export const ROLE_KEY = 'minRole';

/** Skip the auth guard for this route. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Require at least this role in the current organization. */
export const MinRole = (role: Role) => SetMetadata(ROLE_KEY, role);

export const Auth = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AuthContext => ctx.switchToHttp().getRequest().auth,
);
