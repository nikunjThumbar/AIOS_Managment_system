"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, FlaskConical, Play, Plus, Trash2, X } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice, PageHeader } from "@/components/ui";
import { timeAgo, usd, type Agent, type AiModel, type EvalRunDetail, type RunSummary, type TestCaseInput, type TestSetDetail, type TestSetSummary } from "@/lib/types";

const scoreStyle = (s: number | null) => s === null ? "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300" : s >= 4 ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300" : s === 3 ? "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300" : "bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300";
const emptyCase = (): TestCaseInput => ({ prompt: "", expectation: "" });

function CaseEditor({ cases, onChange }: { cases: TestCaseInput[]; onChange: (c: TestCaseInput[]) => void }) {
  const set = (i: number, patch: Partial<TestCaseInput>) => onChange(cases.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  return (
    <div className="space-y-2">
      {cases.map((c, i) => (
        <div key={i} className="rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
          <div className="mb-1 flex items-center justify-between text-xs text-zinc-500"><span>Question {i + 1}</span>
            <button type="button" className="btn-ghost !p-1" onClick={() => onChange(cases.filter((_, j) => j !== i))} disabled={cases.length === 1} aria-label={`Remove question ${i + 1}`}><X size={14} /></button>
          </div>
          <textarea className="input mb-1 min-h-14" placeholder="What the agent is asked" value={c.prompt} maxLength={2000} onChange={(e) => set(i, { prompt: e.target.value })} aria-label={`Question ${i + 1}`} />
          <textarea className="input min-h-14" placeholder="What a good answer must contain (the judge compares the answer with this)" value={c.expectation} maxLength={1000} onChange={(e) => set(i, { expectation: e.target.value })} aria-label={`Expected for question ${i + 1}`} />
        </div>
      ))}
      <button type="button" className="btn-ghost" disabled={cases.length >= 20} onClick={() => onChange([...cases, emptyCase()])}><Plus size={14} /> Add question</button>
    </div>
  );
}

function RunView({ runId }: { runId: string }) {
  const [run, setRun] = useState<EvalRunDetail | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await api<EvalRunDetail>(`/evaluations/runs/${runId}`);
        if (!live) return;
        setRun(r);
        if (r.status === "running") timer = setTimeout(poll, 1500);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    };
    void poll();
    return () => { live = false; clearTimeout(timer); };
  }, [runId]);

  if (error) return <ErrorBox error={error} />;
  if (!run) return <Empty>Loading…</Empty>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className={`badge ${run.status === "done" ? "bg-emerald-100 text-emerald-700" : run.status === "failed" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{run.status === "running" ? "running…" : run.status}</span>
        <span>Version {run.versionNumber}</span>
        {run.avgScore !== null && <span>Average score <b>{run.avgScore.toFixed(1)}</b> / 5</span>}
        {run.passRate !== null && <span>Passed <b>{Math.round(run.passRate * 100)}%</b></span>}
        <span className="text-zinc-500">cost {usd(run.costUsd ?? 0)}</span>
      </div>
      {run.change !== null && run.previous && (
        <p className={`text-sm ${run.change < 0 ? "text-red-600" : run.change > 0 ? "text-emerald-700" : "text-zinc-500"}`}>
          {run.change < 0 ? <ArrowDown size={14} className="mr-1 inline" /> : run.change > 0 ? <ArrowUp size={14} className="mr-1 inline" /> : null}
          {run.change === 0 ? "Same average as" : `${run.change > 0 ? "Up" : "Down"} ${Math.abs(run.change).toFixed(1)} from`} the previous run (version {run.previous.versionNumber}, {run.previous.avgScore?.toFixed(1)}).
          {run.regressions > 0 && <b> {run.regressions} question{run.regressions > 1 ? "s" : ""} got worse.</b>}
        </p>
      )}
      {run.error && <ErrorBox error={run.error} />}
      <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
        {run.results.map((r) => (
          <li key={r.id} className="py-2">
            <button className="flex w-full items-start gap-2 text-left" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
              <span className={`badge shrink-0 ${scoreStyle(r.score)}`}>{r.score ?? "–"}</span>
              <span className="flex-1">{r.prompt}</span>
              {r.regressed && <span className="badge shrink-0 bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300">worse (was {r.previousScore})</span>}
              {r.error && <span className="badge shrink-0 bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300">error</span>}
            </button>
            {open === r.id && (
              <div className="mt-2 ml-8 space-y-2 text-xs">
                <p><b>Should contain:</b> {r.expectation}</p>
                {r.answer && <p className="max-h-48 overflow-auto rounded bg-zinc-50 p-2 whitespace-pre-wrap dark:bg-zinc-950"><b>Answer:</b> {r.answer}</p>}
                {r.reason && <p><b>Judge:</b> {r.reason}</p>}
                {r.error && <p className="text-red-600"><b>Problem:</b> {r.error}</p>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function EvaluationsPage() {
  const me = useSession();
  const canEdit = hasRole(me.role, "OPERATOR");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [models, setModels] = useState<AiModel[]>([]);
  const [sets, setSets] = useState<TestSetSummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TestSetDetail | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [mode, setMode] = useState<"view" | "new" | "edit">("view");
  const [form, setForm] = useState<{ agentId: string; name: string; cases: TestCaseInput[] }>({ agentId: "", name: "", cases: [emptyCase()] });
  const [judge, setJudge] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  const loadSets = useCallback(async () => setSets(await api<TestSetSummary[]>("/evaluations/test-sets")), []);
  const loadDetail = useCallback(async (id: string) => setDetail(await api<TestSetDetail>(`/evaluations/test-sets/${id}`)), []);

  useEffect(() => {
    const t = setTimeout(() => {
      Promise.all([api<Agent[]>("/agents"), api<AiModel[]>("/models"), loadSets()]).then(([a, m]) => { setAgents(a.filter((x) => x.status !== "RETIRED")); setModels(m.filter((x) => x.enabled)); }).catch((e: Error) => setError(e.message));
    }, 0);
    return () => clearTimeout(t);
  }, [loadSets]);
  useEffect(() => {
    if (!selected) return;
    const t = setTimeout(() => loadDetail(selected).catch((e: Error) => setError(e.message)), 0);
    return () => clearTimeout(t);
  }, [selected, loadDetail]);

  const guard = async (fn: () => Promise<void>) => {
    setError(""); setNotice(""); setBusy(true);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    await guard(async () => {
      if (mode === "new") {
        const s = await api<TestSetDetail>("/evaluations/test-sets", { method: "POST", json: form });
        setSelected(s.id);
      } else if (selected) {
        await api(`/evaluations/test-sets/${selected}`, { method: "PATCH", json: { name: form.name, cases: form.cases } });
        await loadDetail(selected);
      }
      setMode("view");
      await loadSets();
    });
  }

  async function start() {
    if (!selected) return;
    await guard(async () => {
      const r = await api<RunSummary>(`/evaluations/test-sets/${selected}/run`, { method: "POST", json: judge ? { judgeModelId: judge } : {} });
      setRunId(r.id);
      await loadDetail(selected);
      await loadSets();
    });
  }

  async function remove() {
    if (!detail || !confirm(`Delete the test set "${detail.name}" and all its results?`)) return;
    await guard(async () => {
      await api(`/evaluations/test-sets/${detail.id}`, { method: "DELETE" });
      setSelected(null); setDetail(null); setRunId(null);
      setNotice("Test set deleted.");
      await loadSets();
    });
  }

  const openNew = () => { setForm({ agentId: agents[0]?.id ?? "", name: "", cases: [emptyCase()] }); setMode("new"); setRunId(null); };
  const openEdit = () => { if (detail) { setForm({ agentId: detail.agent.id, name: detail.name, cases: detail.cases.map(({ prompt, expectation }) => ({ prompt, expectation })) }); setMode("edit"); } };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title="Test sets & evaluations" subtitle="Save questions for an agent with what a good answer must contain. Run them after any change: an AI judge scores each answer 1–5 and shows what got worse." />
      <ErrorBox error={error} />
      <Notice text={notice} />
      <div className="grid gap-4 md:grid-cols-[17rem_1fr]">
        <aside className="card !p-3">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><FlaskConical size={16} /> Test sets</h2>
          {sets.length === 0 ? <p className="py-2 text-xs text-zinc-500">None yet.</p> : (
            <ul className="space-y-1">
              {sets.map((s) => (
                <li key={s.id}>
                  <button onClick={() => { setSelected(s.id); setMode("view"); setRunId(s.runs[0]?.id ?? null); }} className={`w-full rounded-lg px-3 py-2 text-left text-sm ${s.id === selected ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
                    <span className="block font-medium">{s.name}</span>
                    <span className="text-xs text-zinc-500">{s.agent.name} · {s._count.cases} questions{s.runs[0]?.avgScore != null && ` · last ${s.runs[0].avgScore.toFixed(1)}/5`}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {canEdit && <button className="btn mt-3 w-full" onClick={openNew} disabled={agents.length === 0}><Plus size={16} /> New test set</button>}
        </aside>

        <div className="space-y-4">
          {mode !== "view" ? (
            <form onSubmit={save} className="card space-y-3">
              <h2 className="font-medium">{mode === "new" ? "New test set" : "Edit test set"}</h2>
              <div className="grid gap-2 sm:grid-cols-2">
                <input className="input" placeholder="Name, e.g. Refund questions" value={form.name} minLength={2} maxLength={80} required onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label="Name" />
                <select className="input" value={form.agentId} disabled={mode === "edit"} onChange={(e) => setForm({ ...form, agentId: e.target.value })} aria-label="Agent">{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
              </div>
              <CaseEditor cases={form.cases} onChange={(cases) => setForm({ ...form, cases })} />
              <div className="flex justify-end gap-2"><button type="button" className="btn-ghost" onClick={() => setMode("view")}>Cancel</button><button className="btn" disabled={busy || form.cases.some((c) => c.prompt.trim().length < 2 || c.expectation.trim().length < 2)}>Save</button></div>
            </form>
          ) : !detail ? (
            <section className="card"><Empty>Pick a test set on the left, or create one.</Empty></section>
          ) : (
            <>
              <section className="card space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div><h2 className="font-medium">{detail.name}</h2><p className="text-xs text-zinc-500">For {detail.agent.name} · {detail.cases.length} questions</p></div>
                  {canEdit && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select className="input w-auto" value={judge} onChange={(e) => setJudge(e.target.value)} aria-label="Judge model"><option value="">Judge: the agent&apos;s own model</option>{models.map((m) => <option key={m.id} value={m.id}>Judge: {m.displayName}</option>)}</select>
                      <button className="btn" onClick={start} disabled={busy || detail.runs[0]?.status === "running"}><Play size={15} /> Run now</button>
                      <button className="btn-ghost" onClick={openEdit}>Edit</button>
                      <button className="btn-ghost text-red-600" onClick={remove}><Trash2 size={14} /></button>
                    </div>
                  )}
                </div>
                <p className="text-xs text-zinc-500">The agent answers each question as it is now (current version). A stronger judge model gives fairer scores. Runs use the model and count toward cost.</p>
                {detail.runs.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    <span className="py-1 text-zinc-500">History:</span>
                    {detail.runs.map((r) => (
                      <button key={r.id} onClick={() => setRunId(r.id)} className={`rounded-md border px-2 py-1 ${r.id === runId ? "border-indigo-400 bg-indigo-50 dark:bg-indigo-950" : "border-zinc-200 dark:border-zinc-700"}`}>
                        v{r.versionNumber} · {r.status === "done" ? `${r.avgScore?.toFixed(1) ?? "–"}/5` : r.status} · {timeAgo(r.startedAt)}
                      </button>
                    ))}
                  </div>
                )}
              </section>
              {runId ? <section className="card"><RunView key={runId} runId={runId} /></section> : <section className="card"><Empty>Not run yet. Press Run now.</Empty></section>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
