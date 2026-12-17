"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Hand, LayoutDashboard, ListTodo, LogOut, Moon, Settings, Sun } from "lucide-react";
import { api, ApiError, type Me } from "@/lib/api";
import { MODULES } from "@/lib/modules";
import { SessionContext } from "@/components/session";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [me, setMe] = useState<Me | null>(null);

  useEffect(() => {
    api<Me>("/auth/me")
      .then(setMe)
      .catch((e) => (e instanceof ApiError && e.status === 401 ? router.replace("/login") : console.error(e)));
  }, [router]);

  function toggleTheme() {
    const dark = document.documentElement.classList.toggle("dark");
    localStorage.theme = dark ? "dark" : "light";
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (!me) return <div className="grid min-h-screen place-items-center text-sm text-zinc-500">Loading…</div>;

  const navItem = (href: string, label: string, Icon: React.ElementType) => (
    <Link
      key={href}
      href={href}
      className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm ${
        pathname === href
          ? "bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
          : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
      }`}
    >
      <Icon size={17} /> {label}
    </Link>
  );

  return (
    <SessionContext.Provider value={me}>
      <div className="flex min-h-screen">
        <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col border-r border-zinc-200 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-4 flex items-center gap-2 px-2 py-1">
            <span className="grid size-8 place-items-center rounded-lg bg-indigo-600 text-white"><Hand size={16} /></span>
            <span className="font-semibold">AIOS</span>
          </div>
          <nav className="flex-1 space-y-0.5 overflow-y-auto">
            {navItem("/dashboard", "Dashboard", LayoutDashboard)}
            {navItem("/tasks", "Tasks", ListTodo)}
            <p className="px-3 pt-4 pb-1 text-xs font-medium uppercase tracking-wide text-zinc-400">Modules</p>
            {MODULES.map((m) => navItem(`/${m.slug}`, m.name, m.icon))}
          </nav>
          {navItem("/settings", "Settings", Settings)}
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 items-center justify-between border-b border-zinc-200 bg-white px-6 dark:border-zinc-800 dark:bg-zinc-900">
            <span className="text-sm font-medium">{me.organization.name}</span>
            <div className="flex items-center gap-2">
              <span className="text-sm text-zinc-500">{me.user.name}</span>
              <span className="badge">{me.role}</span>
              <button className="btn-ghost" onClick={toggleTheme} aria-label="Toggle dark mode">
                <Moon size={16} className="dark:hidden" /><Sun size={16} className="hidden dark:block" />
              </button>
              <button className="btn-ghost" onClick={logout}><LogOut size={16} /> Sign out</button>
            </div>
          </header>
          <main className="flex-1 p-6">{children}</main>
        </div>
      </div>
    </SessionContext.Provider>
  );
}
