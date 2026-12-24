"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, CheckCircle2, Circle, CircleSlash, Globe, Hand, Loader2, Pause, Pencil, Play, Square, XCircle } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice } from "@/components/ui";
import { STEP_STYLE, metaLine, timeAgo, type StepStatus, type WorkflowRun } from "@/lib/types";

const STEP_ICON: Record<StepStatus, React.ElementType> = {
  PENDING: Circle, RUNNING: Loader2, DONE: CheckCircle2, FAILED: XCircle, SKIPPED: CircleSlash,
};

const duration = (a?: string | null, b?: string | null) =>
  a && b ? `${((new Date(b).getTime() - new Date(a).getTime()) / 1000).toFixed(1)}s` : null;

export default function WorkflowRunPage() {
  const { id } = useParams<{ id: string }>();
  const me = useSession();
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);

  const load = useCallback(() => api<WorkflowRun>(`/workflow-runs/${id}`).then(setRun), [id]);
  useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);

  // Refresh every 2 seconds while the team is working.
  const live = run?.status === "RUNNING" || run?.status === "WAITING";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => load().catch(() => {}), 2000);
    return () => clearInterval(t);
  }, [live, load]);

  if (!run) return error ? <ErrorBox error={error} /> : <Empty>Loading…</Empty>;
  const doneCount = run.steps.filter((s) => s.status === "DONE").length;
  // Finished steps stay collapsed unless opened; the running step and the final result are shown open.
  const isOpen = (i: number) => open.has(i) || (run.status === "DONE" && i === run.steps.length - 1);
  const toggle = (i: number) => setOpen((prev) => { const n = new Set(prev); if (n.has(i)) n.delete(i); else n.add(i); return n; });

  const canAct = hasRole(me.role, "OPERATOR");
  const stoppable = run.status === "RUNNING" || run.status === "PAUSED" || run.status === "WAITING";
  const editable = run.status === "PAUSED" || run.status === "WAITING";

  async function post(action: "cancel" | "pause" | "resume", done: string) {
    setError(""); setNotice("");
    try {
      await api(`/workflow-runs/${id}/${action}`, { method: "POST" });
      setNotice(done);
      await load();
    } catch (e) { setError((e as Error).message); }
  }

  async function saveEdit() {
    if (!editing) return;
    setError("");
    try {
      await api(`/workflow-runs/${id}/steps/${editing.id}`, { method: "PATCH", json: { output: editing.text } });
      setEditing(null);
      setNotice("Saved. The next steps will build on your edited text.");
      await load();
    } catch (e) { setError((e as Error).message); }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <Link href={run.taskId ? "/tasks" : "/workflows"} className="btn-ghost -ml-3"><ArrowLeft size={16} /> {run.taskId ? "Tasks" : "Workflows"}</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-semibold">{run.name} <span className={`badge ${STEP_STYLE[run.status]}`}>{run.status.toLowerCase()}</span></h1>
          <p className="text-sm text-zinc-500">
            {doneCount} of {run.steps.length} steps done · started {timeAgo(run.createdAt)}
            {duration(run.createdAt, run.finishedAt) && ` · took ${duration(run.createdAt, run.finishedAt)}`}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {run.status === "RUNNING" && canAct && <button className="btn-ghost" onClick={() => post("pause", "Pausing: the step working now is stopped and runs again on Resume.")}><Pause size={14} /> Pause</button>}
          {run.status === "PAUSED" && canAct && <button className="btn" onClick={() => post("resume", "Resumed.")}><Play size={14} /> Resume</button>}
          {run.status === "WAITING" && <Link href="/control" className="btn"><Hand size={14} /> Decide in Control Center</Link>}
          {stoppable && canAct && !run.cancelRequested && <button className="btn-ghost text-red-600" onClick={() => post("cancel", "Cancelling.")}><Square size={14} /> Cancel run</button>}
          {run.status === "RUNNING" && run.cancelRequested && <span className="text-sm text-zinc-500">Stopping after the current step…</span>}
        </div>
      </div>
      {run.pausedReason && (run.status === "PAUSED" || run.status === "WAITING") && (
        <p className={`rounded-lg px-3 py-2 text-sm ${run.status === "WAITING" ? "bg-orange-50 text-orange-800 dark:bg-orange-950 dark:text-orange-200" : "bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-200"}`}>
          {run.pausedReason}{editable && " You can edit a finished step's work below before it continues."}
        </p>
      )}
      <ErrorBox error={error} />
      <Notice text={notice} />
      {run.error && <ErrorBox error={run.error} />}

      <section className="card">
        <h2 className="mb-1 text-sm font-medium text-zinc-500">Task</h2>
        <p className="whitespace-pre-wrap text-sm">{run.input}</p>
      </section>

      <ol className="relative space-y-3 border-l-2 border-zinc-200 pl-6 dark:border-zinc-700">
        {run.steps.map((s, i) => {
          const Icon = STEP_ICON[s.status];
          return (
            <li key={s.index} className="relative">
              <span className="absolute top-4 -left-[33px] grid size-4 place-items-center rounded-full bg-white dark:bg-zinc-950">
                <Icon size={16} className={`${s.status === "RUNNING" ? "animate-spin text-amber-500" : s.status === "DONE" ? "text-emerald-500" : s.status === "FAILED" ? "text-red-500" : "text-zinc-400"}`} />
              </span>
              <div className="card !p-0">
                <button className="flex w-full flex-wrap items-center gap-2 p-4 text-left" onClick={() => toggle(i)} aria-expanded={isOpen(i)} disabled={!s.output && !s.error}>
                  <span className="font-medium">Step {i + 1}: {s.name}</span>
                  <span className="text-sm text-zinc-500">{s.agentName}</span>
                  <span className={`badge ml-auto ${STEP_STYLE[s.status]}`}>{s.status === "RUNNING" ? "working…" : s.status.toLowerCase()}</span>
                  {duration(s.startedAt, s.finishedAt) && <span className="text-xs text-zinc-500">{duration(s.startedAt, s.finishedAt)}</span>}
                </button>
                {(isOpen(i) || s.status === "RUNNING") && (
                  <div className="space-y-2 border-t border-zinc-100 p-4 text-sm dark:border-zinc-800">
                    {s.instruction && <p className="text-xs text-zinc-500"><b>Job:</b> {s.instruction}</p>}
                    {s.status === "RUNNING" && <p className="text-zinc-500">This agent is working on its part. The page updates by itself.</p>}
                    {s.error && <ErrorBox error={s.error} />}
                    {editing && editing.id === s.id ? (
                      <div className="space-y-2">
                        <textarea className="input min-h-48 text-sm" value={editing.text} onChange={(e) => setEditing({ id: editing.id, text: e.target.value })} aria-label="Edit this step's work" />
                        <div className="flex justify-end gap-2">
                          <button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
                          <button className="btn" onClick={saveEdit} disabled={!editing.text.trim()}>Save edit</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        {s.output && <p className="whitespace-pre-wrap">{s.output}</p>}
                        {s.meta?.editedByPerson && <p className="text-xs text-sky-600">Edited by a person</p>}
                        {editable && canAct && s.status === "DONE" && s.id && (
                          <button className="btn-ghost -ml-3" onClick={() => setEditing({ id: s.id!, text: s.output ?? "" })}><Pencil size={14} /> Edit this step&apos;s work</button>
                        )}
                      </>
                    )}
                    {s.meta?.sources && s.meta.sources.length > 0 && (
                      <div className="border-t border-zinc-200 pt-2 dark:border-zinc-700">
                        <p className="mb-1 flex items-center gap-1 text-xs font-medium text-zinc-500"><Globe size={12} /> Sources</p>
                        <ol className="list-decimal space-y-0.5 pl-5 text-xs">
                          {s.meta.sources.map((src) => (
                            <li key={src.url}><a href={src.url} target="_blank" rel="noopener noreferrer" className="text-indigo-600 hover:underline dark:text-indigo-400">{src.title || new URL(src.url).hostname}</a></li>
                          ))}
                        </ol>
                      </div>
                    )}
                    {s.meta && <p className="text-xs text-zinc-500">{metaLine(s.meta)}</p>}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
