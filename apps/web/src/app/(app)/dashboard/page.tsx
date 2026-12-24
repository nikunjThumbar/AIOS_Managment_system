"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle, Hand, ListTodo, MessageSquare } from "lucide-react";
import { MODULES } from "@/lib/modules";
import { api } from "@/lib/api";
import { useSession } from "@/components/session";
import { AlertList } from "@/components/alerts";
import { PRIORITY_STYLE, TASK_STATUS_STYLE, timeAgo, type ControlStatus, type ConversationSummary, type TaskSummary } from "@/lib/types";

export default function Dashboard() {
  const { user } = useSession();
  const [chats, setChats] = useState<ConversationSummary[] | null>(null);
  const [tasks, setTasks] = useState<TaskSummary | null>(null);
  const [control, setControl] = useState<ControlStatus | null>(null);

  useEffect(() => {
    api<ConversationSummary[]>("/conversations?take=8").then(setChats).catch(() => setChats([]));
    api<TaskSummary>("/tasks/summary").then(setTasks).catch(() => {});
    api<ControlStatus>("/control/status").then(setControl).catch(() => {});
  }, []);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Welcome, {user.name.split(" ")[0]}</h1>
        <p className="text-sm text-zinc-500">Your AI workforce control system. Modules unlock as each build phase lands.</p>
      </div>

      <AlertList limit={3} />

      {control && (control.pendingApprovals > 0 || control.runs.length > 0) && (
        <Link href="/control" className="card flex items-center gap-3 hover:border-indigo-300 dark:hover:border-indigo-700">
          <Hand size={20} className="text-indigo-600" />
          <div className="text-sm">
            {control.pendingApprovals > 0 && <p className="font-medium text-red-600 dark:text-red-400">{control.pendingApprovals} action{control.pendingApprovals > 1 ? "s" : ""} waiting for your approval</p>}
            {control.runs.length > 0 && <p className="text-zinc-500">{control.runs.length} agent{control.runs.length > 1 ? "s" : ""} working right now</p>}
          </div>
          <span className="btn-ghost ml-auto">Open Control Center</span>
        </Link>
      )}

      {tasks && (
        <section className="card">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-medium"><ListTodo size={18} /> Tasks</h2>
            <Link href="/tasks" className="btn">Give a task</Link>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {([["Total", tasks.total], ["Running", tasks.running], ["Done", tasks.done], ["Failed", tasks.failed], ["Urgent open", tasks.urgentOpen]] as const).map(([label, n]) => (
              <div key={label} className="rounded-lg bg-zinc-50 p-3 dark:bg-zinc-800/50">
                <p className="text-xs text-zinc-500">{label}</p><p className="text-xl font-semibold">{n}</p>
              </div>
            ))}
          </div>
          <h3 className="mt-4 mb-1 flex items-center gap-1.5 text-sm font-medium"><AlertTriangle size={15} className="text-orange-500" /> Needs attention</h3>
          {tasks.needsAttention.length === 0 ? (
            <p className="text-sm text-zinc-500">Nothing urgent. Failed tasks and unfinished high-priority work show up here.</p>
          ) : (
            <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {tasks.needsAttention.map((t) => (
                <li key={t.id}>
                  <Link href="/tasks" className="flex items-center gap-2 py-2 text-sm hover:opacity-80">
                    <span className={`badge shrink-0 ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>
                    <span className="min-w-0 flex-1 truncate">{t.title}</span>
                    <span className="hidden shrink-0 text-xs text-zinc-500 sm:inline">{t.agent?.name}</span>
                    <span className={`badge shrink-0 ${TASK_STATUS_STYLE[t.status]}`}>{t.status.toLowerCase()}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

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
