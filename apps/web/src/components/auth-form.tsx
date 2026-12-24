"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Hand } from "lucide-react";
import { api } from "@/lib/api";

type Field = { name: string; label: string; type?: string; autoComplete?: string };

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const isLogin = mode === "login";
  // After the first workspace exists, registration is closed: colleagues are added by an administrator.
  const [registrationOpen, setRegistrationOpen] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ registrationOpen: boolean }>("/auth/status").then((s) => setRegistrationOpen(s.registrationOpen)).catch(() => setRegistrationOpen(true));
  }, []);

  const fields: Field[] = isLogin
    ? [
        { name: "email", label: "Email", type: "email", autoComplete: "email" },
        { name: "password", label: "Password", type: "password", autoComplete: "current-password" },
      ]
    : [
        { name: "name", label: "Your name", autoComplete: "name" },
        { name: "organizationName", label: "Organization name", autoComplete: "organization" },
        { name: "email", label: "Email", type: "email", autoComplete: "email" },
        { name: "password", label: "Password (min 8 characters)", type: "password", autoComplete: "new-password" },
      ];

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/auth/${mode}`, { method: "POST", json: Object.fromEntries(new FormData(e.currentTarget)) });
      router.replace("/dashboard");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (!isLogin && registrationOpen === false)
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <div className="card w-full max-w-sm space-y-3">
          <h1 className="text-lg font-semibold">Registration is closed</h1>
          <p className="text-sm text-zinc-500">This workspace already exists. Ask an administrator to add you in Settings, then sign in with the email and password they give you.</p>
          <Link className="btn w-full" href="/login">Sign in</Link>
        </div>
      </main>
    );

  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <form onSubmit={onSubmit} className="card w-full max-w-sm space-y-4">
        <div className="flex items-center gap-2">
          <span className="grid size-9 place-items-center rounded-lg bg-indigo-600 text-white"><Hand size={18} /></span>
          <div>
            <h1 className="text-lg font-semibold">{isLogin ? "Sign in to AIOS" : "Create your AIOS workspace"}</h1>
            <p className="text-xs text-zinc-500">AI Management Operating System</p>
          </div>
        </div>
        {fields.map((f) => (
          <div key={f.name}>
            <label className="label" htmlFor={f.name}>{f.label}</label>
            <input className="input" id={f.name} name={f.name} type={f.type ?? "text"} autoComplete={f.autoComplete} required />
          </div>
        ))}
        {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}
        <button className="btn w-full" disabled={busy}>{busy ? "Please wait…" : isLogin ? "Sign in" : "Create workspace"}</button>
        {(!isLogin || registrationOpen) && (
          <p className="text-center text-sm text-zinc-500">
            {isLogin ? "New here? " : "Already have an account? "}
            <Link className="text-indigo-600 hover:underline" href={isLogin ? "/register" : "/login"}>
              {isLogin ? "Create a workspace" : "Sign in"}
            </Link>
          </p>
        )}
        {isLogin && registrationOpen === false && <p className="text-center text-xs text-zinc-500">No account yet? Ask your administrator to add you.</p>}
      </form>
    </main>
  );
}
