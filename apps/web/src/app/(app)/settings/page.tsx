"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, hasRole, ROLES, type Role } from "@/lib/api";
import { useSession } from "@/components/session";

interface Member { id: string; role: Role; user: { id: string; name: string; email: string } }
interface AuditLog { id: string; action: string; actorType: string; actorId: string | null; meta: unknown; createdAt: string }

export default function SettingsPage() {
  const me = useSession();
  const isAdmin = hasRole(me.role, "ADMIN");
  const [members, setMembers] = useState<Member[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(
    () =>
      Promise.all([
        api<Member[]>("/organization/members"),
        isAdmin ? api<AuditLog[]>("/audit-logs") : Promise.resolve([]),
      ]).then(([m, l]) => {
        setMembers(m);
        setLogs(l);
      }),
    [isAdmin],
  );

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
  }, [load]);

  const names = Object.fromEntries(members.map((m) => [m.user.id, m.user.name]));

  async function addMember(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== ""));
    setError("");
    try {
      await api("/organization/members", { method: "POST", json: data });
      form.reset();
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  async function changeRole(id: string, role: Role) {
    setError("");
    try {
      await api(`/organization/members/${id}`, { method: "PATCH", json: { role } });
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}

      <section className="card">
        <h2 className="mb-3 font-medium">Members of {me.organization.name}</h2>
        <table className="w-full text-sm">
          <tbody>
            {members.map((m) => (
              <tr key={m.id} className="border-t border-zinc-100 dark:border-zinc-800">
                <td className="py-2">{m.user.name}</td>
                <td className="py-2 text-zinc-500">{m.user.email}</td>
                <td className="py-2 text-right">
                  {isAdmin && m.user.id !== me.user.id ? (
                    <select className="input w-auto py-1" value={m.role} onChange={(e) => changeRole(m.id, e.target.value as Role)}>
                      {ROLES.map((r) => <option key={r}>{r}</option>)}
                    </select>
                  ) : <span className="badge">{m.role}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        {isAdmin && (
          <form onSubmit={addMember} className="mt-4 grid gap-2 border-t border-zinc-100 pt-4 sm:grid-cols-5 dark:border-zinc-800">
            <input className="input" name="email" type="email" placeholder="Email" required />
            <input className="input" name="name" placeholder="Name (new user)" />
            <input className="input" name="password" type="password" placeholder="Password (new user)" autoComplete="new-password" />
            <select className="input" name="role" defaultValue="VIEWER">{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
            <button className="btn">Add member</button>
          </form>
        )}
      </section>

      {isAdmin && (
        <section className="card">
          <h2 className="mb-3 font-medium">Audit log</h2>
          <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
            {logs.map((l) => (
              <li key={l.id} className="flex justify-between gap-4 py-2">
                <span><code className="text-indigo-600 dark:text-indigo-400">{l.action}</code> by {l.actorId ? names[l.actorId] ?? l.actorType : l.actorType}</span>
                <span className="shrink-0 text-zinc-500">{new Date(l.createdAt).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
