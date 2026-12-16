export const ROLES = ['VIEWER', 'REVIEWER', 'OPERATOR', 'ADMIN', 'OWNER'] as const;
export type Role = (typeof ROLES)[number];

/** True when `role` is at least `min` in the hierarchy VIEWER < REVIEWER < OPERATOR < ADMIN < OWNER. */
export const hasRole = (role: string, min: Role) =>
  ROLES.indexOf(role as Role) >= ROLES.indexOf(min);
