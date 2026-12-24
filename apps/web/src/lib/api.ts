export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const { json, ...rest } = init ?? {};
  const res = await fetch(`/api${path}`, {
    ...rest,
    credentials: "include",
    headers: json !== undefined ? { "Content-Type": "application/json", ...rest.headers } : rest.headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = Array.isArray(data?.message) ? data.message.join(", ") : data?.message;
    throw new ApiError(res.status, msg ?? res.statusText);
  }
  return data as T;
}

export type Role = "VIEWER" | "REVIEWER" | "OPERATOR" | "ADMIN" | "OWNER";
export const ROLES: Role[] = ["VIEWER", "REVIEWER", "OPERATOR", "ADMIN", "OWNER"];
export const hasRole = (role: Role, min: Role) => ROLES.indexOf(role) >= ROLES.indexOf(min);

export interface Me {
  user: { id: string; name: string; email: string };
  organization: { id: string; name: string; slug: string };
  role: Role;
}
