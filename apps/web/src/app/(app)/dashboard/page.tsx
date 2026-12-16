"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { MessageSquare } from "lucide-react";
import { MODULES } from "@/lib/modules";
import { api } from "@/lib/api";
import { useSession } from "@/components/session";
import { timeAgo, type ConversationSummary } from "@/lib/types";

export default function Dashboard() {
  const { user } = useSession();
  const [chats, setChats] = useState<ConversationSummary[] | null>(null);

  useEffect(() => {
    api<ConversationSummary[]>("/conversations?take=8").then(setChats).catch(() => setChats([]));
  }, []);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Welcome, {user.name.split(" ")[0]}</h1>
        <p className="text-sm text-zinc-500">Your AI workforce control system. Modules unlock as each build phase lands.</p>
      </div>

      <section className="card">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-medium">Recent chats</h2>
          <Link href="/agents" className="text-sm text-indigo-600 hover:underline dark:text-indigo-400">All agents</Link>
        </div>
        {chats === null ? <p className="py-2 text-sm text-zinc-500">Loading…</p> : chats.length === 0 ? (
          <p className="py-2 text-sm text-zinc-500">No chats yet. Open an agent and send it a message; the conversation is saved automatically.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {chats.map((c) => (
              <li key={c.id}>
                <Link href={`/agents/${c.agentId}?c=${c.id}`} className="flex items-center gap-3 py-2 text-sm hover:opacity-80">
                  <MessageSquare size={16} className="shrink-0 text-zinc-400" />
                  <span className="min-w-0 flex-1 truncate">{c.title}</span>
                  <span className="badge shrink-0">{c.agent.name}</span>
                  <span className="w-28 shrink-0 text-right text-xs text-zinc-500">{c._count.messages} msgs · {timeAgo(c.updatedAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {MODULES.map((m) => (
          <Link key={m.slug} href={`/${m.slug}`} className="card transition hover:border-indigo-400">
            <div className="mb-3 flex items-center justify-between">
              <span className="grid size-9 place-items-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                <m.icon size={18} />
              </span>
              <span className="badge">Phase {m.phase}</span>
            </div>
            <h2 className="font-medium">{m.name}</h2>
            <p className="mt-1 text-sm text-zinc-500">{m.summary}</p>
          </Link>
        ))}
      </div>
    </div>
  );
}
