"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { OctagonX, Play, Square } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice, PageHeader } from "@/components/ui";
import { RISK_STYLE, timeAgo, type Approval, type ControlStatus } from "@/lib/types";

const DECIDED_STYLE: Record<string, string> = {
  DONE: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
  FAILED: "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300",
  REJECTED: "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  RUNNING: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
};

const seconds = (from: number) => `${Math.max(0, Math.round((Date.now() - from) / 1000))}s`;

/** One pending action: its request can be edited before approving. */
function ApprovalCard({ a, canAct, onDone }: { a: Approval; canAct: boolean; onDone: (msg: string, failed?: boolean) => void }) {
  const [input, setInput] = useState<Record<string, unknown>>(a.input);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const edited = JSON.stringify(input) !== JSON.stringify(a.input);

  async function decide(kind: "approve" | "reject") {
    setBusy(true);
    setError("");
    try {
      const r = await api<Approval>(`/approvals/${a.id}/${kind}`, { method: "POST", json: { ...(kind === "approve" && edited && { input }), ...(note && { note }) } });
      if (kind === "reject") onDone(`Rejected: ${a.summary}`);
      else if (r.status === "DONE") onDone(`Done: ${r.summary}`);
      else onDone(`Approved, but it failed: ${r.error}`, true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`badge ${RISK_STYLE[a.risk]}`}>{a.risk} risk</span>
        <span className="font-medium">{a.summary}</span>
      </div>
      <p className="text-xs text-zinc-500">
        Asked by <Link className="underline" href={`/agents/${a.agentId}`}>{a.agentName}</Link> · {a.source} · {timeAgo(a.createdAt)} · tool {a.tool}
      </p>
      <div className="grid gap-2">
        {Object.entries(input).map(([key, value]) => {
          const text = typeof value === "string" ? value : JSON.stringify(value);
          const long = key === "body" || text.length > 80;
          const set = (v: string) => setInput((cur) => ({ ...cur, [key]: typeof value === "string" ? v : safeJson(v, value) }));
          return (
            <label key={key} className="text-sm">
              <span className="label">{key}</span>
              {long ? (
                <textarea className="input min-h-24 font-mono text-xs" value={text} disabled={!canAct || busy} onChange={(e) => set(e.target.value)} />
              ) : (
                <input className="input" value={text} disabled={!canAct || busy} onChange={(e) => set(e.target.value)} />
              )}
            </label>
          );
        })}
      </div>
      <ErrorBox error={error} />
      {canAct && (
        <div className="flex flex-wrap items-center gap-2">
          <input className="input max-w-xs" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} aria-label="Decision note" />
          <button className="btn" disabled={busy} onClick={() => decide("approve")}>{edited ? "Approve with edits" : "Approve"}</button>
          <button className="btn-ghost" disabled={busy} onClick={() => decide("reject")}>Reject</button>
          {edited && <button className="btn-ghost" disabled={busy} onClick={() => setInput(a.input)}>Undo edits</button>}
        </div>
      )}
    </li>
  );
}

function safeJson(text: string, fallback: unknown) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export default function ControlCenterPage() {
  const me = useSession();
  const canAct = hasRole(me.role, "OPERATOR");
  const canResume = hasRole(me.role, "ADMIN");
  const [status, setStatus] = useState<ControlStatus | null>(null);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [, tick] = useState(0);

  const load = useCallback(async () => {
    try {
      const [s, a] = await Promise.all([api<ControlStatus>("/control/status"), api<Approval[]>("/approvals")]);
      setStatus(s);
      setApprovals(a);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const poll = setInterval(load, 2_000);
    const clock = setInterval(() => tick((n) => n + 1), 1_000);
    return () => (clearTimeout(first), clearInterval(poll), clearInterval(clock));
  }, [load]);

  async function act(path: string, done: string, confirmText?: string) {
    if (confirmText && !confirm(confirmText)) return;
    setError("");
    try {
      const r = await api<{ runsStopped?: number; workflowsCancelled?: number }>(path, { method: "POST" });
      window.dispatchEvent(new Event("aios:control-changed")); // refreshes the banner at once
      setNotice(r?.runsStopped != null ? `${done}: ${r.runsStopped} run(s) stopped, ${r.workflowsCancelled} workflow(s) cancelled.` : done);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const pending = approvals.filter((a) => a.status === "PENDING");
  const decided = approvals.filter((a) => a.status !== "PENDING").slice(0, 15);

  return (
    <div className="space-y-6">
      <PageHeader title="Control Center" subtitle="Approve risky actions, watch agents work, and stop them at any time.">
        {status?.halted ? (
          canResume && <button className="btn bg-emerald-600 hover:bg-emerald-500" onClick={() => act("/control/resume", "Agents resumed")}><Play size={16} /> Resume all agents</button>
        ) : (
          canAct && (
            <button className="btn bg-red-600 hover:bg-red-500" onClick={() => act("/control/stop-all", "Kill switch on", "Stop every agent now? Running work is stopped and no agent can start until an admin resumes them.")}>
              <OctagonX size={16} /> Stop all agents
            </button>
          )
        )}
      </PageHeader>
      <ErrorBox error={error} />
      <Notice text={notice} />
      {status?.halted && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          The kill switch has been on since {new Date(status.haltedAt!).toLocaleString()}. Tasks, workflows and chats cannot start any agent.
          {!canResume && " Ask an admin to resume."}
        </p>
      )}

      <section className="card">
        <h2 className="mb-1 font-medium">Live runs <span className="badge ml-1">{status?.runs.length ?? 0}</span></h2>
        <p className="mb-2 text-xs text-zinc-500">What every agent is doing right now. Updates every 2 seconds.</p>
        {!status?.runs.length ? (
          <Empty>No agent is running.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
            {status.runs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p><Link className="font-medium underline" href={`/agents/${r.agentId}`}>{r.agentName}</Link> <span className="badge ml-1">{r.source}</span></p>
                  <p className="truncate text-xs text-zinc-500">{r.label}</p>
                </div>
                <div className="flex items-center gap-3 text-xs text-zinc-500">
                  <span className="inline-flex items-center gap-1.5"><span className="size-2 animate-pulse rounded-full bg-emerald-500" />{r.activity}</span>
                  <span>{r.steps} steps · {seconds(r.startedAt)}</span>
                  {canAct && <button className="btn-ghost text-red-600" onClick={() => act(`/control/runs/${r.id}/stop`, `Stopped ${r.agentName}`)}><Square size={14} /> Stop</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <h2 className="mb-1 font-medium">Approval inbox <span className="badge ml-1">{pending.length}</span></h2>
        <p className="mb-2 text-xs text-zinc-500">High-risk actions (emails, API calls that change data) wait here. Nothing happens until someone approves; you can edit the request first.</p>
        {pending.length === 0 ? (
          <Empty>Nothing waiting for approval.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
            {pending.map((a) => <ApprovalCard key={a.id} a={a} canAct={canAct} onDone={(m, failed) => (failed ? (setError(m), setNotice("")) : (setNotice(m), setError("")), load())} />)}
          </ul>
        )}
      </section>

      <section className="card">
        <h2 className="mb-2 font-medium">Decided</h2>
        {decided.length === 0 ? (
          <Empty>No decisions yet.</Empty>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
            {decided.map((a) => (
              <li key={a.id} className="space-y-1 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={`badge ${DECIDED_STYLE[a.status] ?? ""}`}>{a.status.toLowerCase()}</span>
                  <span>{a.summary}</span>
                  <span className="text-xs text-zinc-500">· {a.agentName} · {timeAgo(a.decidedAt ?? a.createdAt)}</span>
                </div>
                {a.note && <p className="text-xs text-zinc-500">Note: {a.note}</p>}
                {a.error && <p className="text-xs text-red-600">{a.error}</p>}
                {a.status === "DONE" && a.result != null && (
                  <pre className="max-h-32 overflow-auto rounded bg-zinc-50 p-2 text-xs dark:bg-zinc-950">{JSON.stringify(a.result, null, 2)}</pre>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
