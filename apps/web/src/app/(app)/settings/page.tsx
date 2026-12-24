"use client";

import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import { api, hasRole, ROLES, type Role } from "@/lib/api";
import { useSession } from "@/components/session";
import { ErrorBox, Notice } from "@/components/ui";
import { ApiKeysPanel } from "@/components/api-keys-panel";

interface Member { id: string; role: Role; user: { id: string; name: string; email: string } }
interface ApiToken { id: string; name: string; prefix: string; scope?: string; createdAt: string; lastUsedAt: string | null; expiresAt: string | null }
interface AuditLog { id: string; action: string; actorType: string; actorId: string | null; meta: unknown; createdAt: string }

export default function SettingsPage() {
  const me = useSession();
  const isAdmin = hasRole(me.role, "ADMIN");
  const [members, setMembers] = useState<Member[]>([]);
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [resetFor, setResetFor] = useState<string | null>(null);
  const [tokens, setTokens] = useState<ApiToken[]>([]);
  const [fresh, setFresh] = useState<{ name: string; token: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    () =>
      Promise.all([
        api<Member[]>("/organization/members"),
        api<ApiToken[]>("/tokens").then(setTokens),
        isAdmin ? api<AuditLog[]>("/audit-logs") : Promise.resolve([]),
      ]).then(([m, , l]) => {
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

  async function changePassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setError(""); setNotice("");
    if (f.get("newPassword") !== f.get("repeat")) { setError("The two new passwords are not the same"); return; }
    try {
      await api("/auth/change-password", { method: "POST", json: { currentPassword: f.get("currentPassword"), newPassword: f.get("newPassword") } });
      form.reset();
      setNotice("Password changed. Your other devices were signed out.");
    } catch (err) { setError((err as Error).message); }
  }

  async function createToken(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    const days = Number(f.get("days"));
    setError(""); setNotice(""); setCopied(false);
    try {
      const t = await api<ApiToken & { token: string }>("/tokens", { method: "POST", json: { name: f.get("name"), ...(days ? { expiresInDays: days } : {}) } });
      setFresh({ name: t.name, token: t.token });
      form.reset();
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  async function revokeToken(t: ApiToken) {
    if (!confirm(`Revoke "${t.name}"? Any browser using it is disconnected at once.`)) return;
    setError(""); setNotice("");
    try {
      await api(`/tokens/${t.id}`, { method: "DELETE" });
      setNotice(`"${t.name}" was revoked.`);
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  async function copyToken() {
    if (!fresh) return;
    await navigator.clipboard.writeText(fresh.token);
    setCopied(true);
  }

  async function resetPassword(e: FormEvent<HTMLFormElement>, m: Member) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setError(""); setNotice("");
    try {
      await api(`/organization/members/${m.id}/reset-password`, { method: "POST", json: { password: f.get("password") } });
      setResetFor(null);
      setNotice(`New password set for ${m.user.name}. Give it to them in person or by phone, and ask them to change it after signing in.`);
    } catch (err) { setError((err as Error).message); }
  }

  async function removeMember(m: Member) {
    if (!confirm(`Remove ${m.user.name} (${m.user.email})? They are signed out at once and lose access to this workspace. Their past chats stay.`)) return;
    setError(""); setNotice("");
    try {
      await api(`/organization/members/${m.id}`, { method: "DELETE" });
      setNotice(`${m.user.name} was removed.`);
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
      <ErrorBox error={error} />
      <Notice text={notice} />

      <section className="card">
        <h2 className="mb-1 font-medium">Change my password</h2>
        <p className="mb-3 text-xs text-zinc-500">Your other devices and browsers are signed out when you change it.</p>
        <form onSubmit={changePassword} className="grid gap-2 sm:grid-cols-4">
          <input className="input" name="currentPassword" type="password" placeholder="Current password" autoComplete="current-password" required />
          <input className="input" name="newPassword" type="password" placeholder="New password (min 8)" autoComplete="new-password" minLength={8} required />
          <input className="input" name="repeat" type="password" placeholder="Repeat new password" autoComplete="new-password" minLength={8} required />
          <button className="btn">Change password</button>
        </form>
      </section>

      <section className="card">
        <h2 className="mb-1 font-medium">Browser extension</h2>
        <p className="mb-3 text-xs text-zinc-500">
          Connect the AIOS Chrome extension with a personal token. A token can use agents, give tasks and decide approvals, but cannot manage members, providers or settings. Changing your password disconnects all your tokens.
        </p>
        {fresh && (
          <div className="mb-3 space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950">
            <p className="font-medium">Your new token for &ldquo;{fresh.name}&rdquo;. Copy it now: it is shown only once.</p>
            <div className="flex gap-2">
              <input className="input font-mono text-xs" readOnly value={fresh.token} onFocus={(e) => e.currentTarget.select()} aria-label="New token" />
              <button className="btn" type="button" onClick={copyToken}>{copied ? "Copied" : "Copy"}</button>
              <button className="btn-ghost" type="button" onClick={() => setFresh(null)}>Done</button>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-400">Paste it into the extension&apos;s settings page. Treat it like a password.</p>
          </div>
        )}
        {tokens.some((t) => t.scope !== "service") && (
          <ul className="mb-3 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
            {tokens.filter((t) => t.scope !== "service").map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 py-2">
                <span className="font-medium">{t.name}</span>
                <code className="text-xs text-zinc-500">{t.prefix}…</code>
                <span className="text-xs text-zinc-500">
                  created {new Date(t.createdAt).toLocaleDateString()} · {t.lastUsedAt ? `used ${new Date(t.lastUsedAt).toLocaleString()}` : "never used"}
                  {t.expiresAt && ` · expires ${new Date(t.expiresAt).toLocaleDateString()}`}
                </span>
                <button className="btn-ghost ml-auto text-red-600" onClick={() => revokeToken(t)}>Revoke</button>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={createToken} className="grid gap-2 sm:grid-cols-4">
          <input className="input sm:col-span-2" name="name" placeholder="Name, e.g. Chrome on my laptop" minLength={2} maxLength={60} required />
          <select className="input" name="days" defaultValue="90" aria-label="Expires after">
            <option value="30">Expires in 30 days</option>
            <option value="90">Expires in 90 days</option>
            <option value="365">Expires in 1 year</option>
            <option value="0">Never expires</option>
          </select>
          <button className="btn">Create token</button>
        </form>
      </section>

      {hasRole(me.role, "ADMIN") && <ApiKeysPanel />}

      <section className="card">
        <h2 className="mb-3 font-medium">Members of {me.organization.name}</h2>
        <table className="w-full text-sm">
          <tbody>
            {members.map((m) => (
              <Fragment key={m.id}>
              <tr className="border-t border-zinc-100 dark:border-zinc-800">
                <td className="py-2">{m.user.name}</td>
                <td className="py-2 text-zinc-500">{m.user.email}</td>
                <td className="py-2 text-right">
                  {isAdmin && m.user.id !== me.user.id ? (
                    <div className="flex items-center justify-end gap-1">
                      <select className="input w-auto py-1" value={m.role} onChange={(e) => changeRole(m.id, e.target.value as Role)} aria-label={`Role of ${m.user.name}`}>
                        {ROLES.map((r) => <option key={r}>{r}</option>)}
                      </select>
                      <button className="btn-ghost" onClick={() => setResetFor(resetFor === m.id ? null : m.id)}>Reset password</button>
                      <button className="btn-ghost text-red-600" onClick={() => removeMember(m)}>Remove</button>
                    </div>
                  ) : <span className="badge">{m.role}</span>}
                </td>
              </tr>
              {resetFor === m.id && (
                <tr>
                  <td colSpan={3} className="pb-3">
                    <form onSubmit={(e) => resetPassword(e, m)} className="flex flex-wrap items-center justify-end gap-2">
                      <span className="text-xs text-zinc-500">New password for {m.user.name}:</span>
                      <input className="input w-56" name="password" type="text" minLength={8} required placeholder="At least 8 characters" autoComplete="off" />
                      <button className="btn">Set password</button>
                    </form>
                  </td>
                </tr>
              )}
              </Fragment>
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
