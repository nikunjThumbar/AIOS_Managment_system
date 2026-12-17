"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ChevronDown, ChevronRight, Globe, MessageSquare, RotateCcw, Send, Trash2, Zap } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, PageHeader } from "@/components/ui";
import {
  PRIORITY_STYLE, TASK_STATUS_STYLE, TIER_LABEL, metaLine, timeAgo,
  type Agent, type Task, type TaskStatus,
} from "@/lib/types";

const FILTERS: { label: string; value: TaskStatus | "" }[] = [
  { label: "All", value: "" },
  { label: "Running", value: "RUNNING" },
  { label: "Done", value: "DONE" },
  { label: "Failed", value: "FAILED" },
];

const seconds = (t: Task) =>
  t.startedAt && t.finishedAt ? `${((new Date(t.finishedAt).getTime() - new Date(t.startedAt).getTime()) / 1000).toFixed(1)}s` : null;

function TaskCard({ t, open, onToggle, onRetry, onDelete, canEdit }: {
  t: Task; open: boolean; onToggle: () => void; onRetry: () => void; onDelete: () => void; canEdit: boolean;
}) {
  const running = t.status === "RUNNING" || t.status === "ROUTING";
  return (
    <li className="card !p-0">
      <button className="flex w-full items-start gap-3 p-4 text-left" onClick={onToggle} aria-expanded={open}>
        {open ? <ChevronDown size={16} className="mt-1 shrink-0 text-zinc-400" /> : <ChevronRight size={16} className="mt-1 shrink-0 text-zinc-400" />}
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{t.title}</span>
            <span className={`badge ${PRIORITY_STYLE[t.priority]}`}>{t.priority}</span>
            <span className={`badge ${TASK_STATUS_STYLE[t.status]}`}>{running ? "running…" : t.status.toLowerCase()}</span>
          </div>
          <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-zinc-500">
            <span>Agent: <b className="font-medium text-zinc-700 dark:text-zinc-300">{t.agent?.name ?? "—"}</b></span>
            <span>{t.complexity} · {t.modelTier ? `${TIER_LABEL[t.modelTier]} model` : "agent's model"}{t.plannedModel ? ` (${t.plannedModel})` : ""}</span>
            {t.answeredBy && t.answeredBy !== t.plannedModel && <span>answered by {t.answeredBy}</span>}
            {seconds(t) && <span>{seconds(t)}</span>}
            <span>{timeAgo(t.createdAt)}</span>
          </p>
        </div>
      </button>

      {open && (
        <div className="space-y-3 border-t border-zinc-100 p-4 text-sm dark:border-zinc-800">
          <div className="rounded-lg bg-zinc-50 p-3 text-xs dark:bg-zinc-800/50">
            <p className="mb-1 flex items-center gap-1 font-medium text-zinc-600 dark:text-zinc-300"><Zap size={12} /> Routing decision</p>
            <p className="text-zinc-600 dark:text-zinc-400">{t.routerReason}</p>
            <p className="mt-1 text-zinc-500">Decided by {t.routedBy}{t.routingMs != null ? ` in ${(t.routingMs / 1000).toFixed(2)}s` : ""}</p>
          </div>
          <details>
            <summary className="cursor-pointer text-xs font-medium text-zinc-500">Task description</summary>
            <p className="mt-1 whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">{t.description}</p>
          </details>

          {running && <p className="text-zinc-500">The agent is working on it… this page updates by itself.</p>}
          {t.error && <ErrorBox error={t.error} />}
          {t.result && (
            <div>
              <p className="whitespace-pre-wrap">{t.result}</p>
              {t.resultMeta?.sources && t.resultMeta.sources.length > 0 && (
                <div className="mt-3 border-t border-zinc-200 pt-2 dark:border-zinc-700">
                  <p className="mb-1 flex items-center gap-1 text-xs font-medium text-zinc-500"><Globe size={12} /> Sources</p>
                  <ol className="list-decimal space-y-0.5 pl-5 text-xs">
                    {t.resultMeta.sources.map((s) => (
                      <li key={s.url}>
                        <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-indigo-600 hover:underline dark:text-indigo-400">
                          {s.title || new URL(s.url).hostname}
                        </a>
                      </li>
                    ))}
                  </ol>
                </div>
              )}
              {t.resultMeta && <p className="mt-2 text-xs text-zinc-500">{metaLine(t.resultMeta)}</p>}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            {t.conversationId && t.agentId && (
              <Link className="btn-ghost" href={`/agents/${t.agentId}?c=${t.conversationId}`}><MessageSquare size={14} /> Continue in chat</Link>
            )}
            {canEdit && t.status === "FAILED" && <button className="btn-ghost" onClick={onRetry}><RotateCcw size={14} /> Retry</button>}
            {canEdit && !running && <button className="btn-ghost text-red-600" onClick={onDelete}><Trash2 size={14} /> Delete</button>}
          </div>
        </div>
      )}
    </li>
  );
}

export default function TasksPage() {
  const me = useSession();
  const canEdit = hasRole(me.role, "OPERATOR");
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [filter, setFilter] = useState<TaskStatus | "">("");
  const [open, setOpen] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => api<Task[]>(`/tasks${filter ? `?status=${filter}` : ""}`).then(setTasks), [filter]);

  useEffect(() => {
    load().catch((e: Error) => setError(e.message));
    api<Agent[]>("/agents").then((a) => setAgents(a.filter((x) => x.status === "ACTIVE" || x.status === "DRAFT"))).catch(() => {});
  }, [load]);

  // Refresh every 3 seconds while any task is still running.
  const anyRunning = tasks?.some((t) => t.status === "RUNNING" || t.status === "ROUTING");
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => load().catch(() => {}), 3000);
    return () => clearInterval(timer);
  }, [anyRunning, load]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries([...new FormData(form)].filter(([, v]) => v !== ""));
    setSending(true);
    setError("");
    try {
      const t = await api<Task>("/tasks", { method: "POST", json: data });
      form.reset();
      setOpen(t.id);
      setFilter("");
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function act(fn: () => Promise<unknown>) {
    setError("");
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Tasks" subtitle="Describe the work. A fast router model picks the right specialist, the priority and how strong a model the job needs — in about a second." />
      <ErrorBox error={error} />

      {canEdit && (
        <form onSubmit={submit} className="card space-y-3">
          <label className="label" htmlFor="description">New task</label>
          <textarea className="input min-h-28" id="description" name="description" required minLength={5}
            placeholder="e.g. Our Laravel API returns 500 when a user uploads a profile photo larger than 2 MB. Find the cause and fix it." />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select className="input w-auto" name="agentId" defaultValue="" aria-label="Agent">
              <option value="">Let the router choose the agent</option>
              {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <button className="btn" disabled={sending}><Send size={16} /> {sending ? "Routing…" : "Send task"}</button>
          </div>
        </form>
      )}

      <div className="flex gap-1">
        {FILTERS.map((f) => (
          <button key={f.label} onClick={() => setFilter(f.value)}
            className={`rounded-lg px-3 py-1.5 text-sm ${filter === f.value ? "bg-indigo-600 text-white" : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}>
            {f.label}
          </button>
        ))}
      </div>

      {tasks === null ? <Empty>Loading…</Empty> : tasks.length === 0 ? (
        <div className="card"><Empty>No tasks yet. Describe a piece of work above and the right agent will pick it up.</Empty></div>
      ) : (
        <ul className="space-y-3">
          {tasks.map((t) => (
            <TaskCard key={t.id} t={t} canEdit={canEdit} open={open === t.id}
              onToggle={() => setOpen(open === t.id ? null : t.id)}
              onRetry={() => act(() => api(`/tasks/${t.id}/retry`, { method: "POST" }))}
              onDelete={() => { if (confirm("Delete this task?")) act(() => api(`/tasks/${t.id}`, { method: "DELETE" })); }} />
          ))}
        </ul>
      )}
    </div>
  );
}
