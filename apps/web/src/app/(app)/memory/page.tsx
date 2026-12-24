"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen, Brain, Check, ChevronDown, ChevronRight, FileText, Globe, Pencil, Plus, Search, Trash2, Upload, X } from "lucide-react";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { Empty, ErrorBox, Notice, PageHeader } from "@/components/ui";
import { readAsDataUrl } from "@/lib/images";
import { timeAgo, type Agent, type KnowledgeCollection, type KnowledgeDocument, type MemoryItem, type Passage } from "@/lib/types";

const FILE_ACCEPT = ".pdf,.docx,.txt,.md,.markdown,.csv,.tsv,.log,.json,.yaml,.yml";
const MAX_FILE_MB = 6;
const MAX_NOTE = 600;

const sizeText = (n: number) => (n < 1024 ? `${n} B` : n < 1_048_576 ? `${Math.round(n / 1024)} KB` : `${(n / 1_048_576).toFixed(1)} MB`);
function omit<T>(o: Record<string, T>, key: string) {
  const copy = { ...o };
  delete copy[key];
  return copy;
}
const SOURCE_LABEL = { file: "file", text: "pasted text", url: "web page" } as const;

/** Marks the words of a question inside a passage, so a person sees why it matched. */
function Highlight({ text, query }: { text: string; query: string }) {
  const words = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return <>{text}</>;
  return (
    <>
      {text.split(new RegExp(`(${words.join("|")})`, "gi")).map((part, i) =>
        i % 2 ? <mark key={i} className="rounded bg-amber-200 px-0.5 text-inherit dark:bg-amber-700/60">{part}</mark> : <Fragment key={i}>{part}</Fragment>,
      )}
    </>
  );
}

/* ------------------------------------------------------------------ knowledge */

function KnowledgeTab() {
  const me = useSession();
  const canAdd = hasRole(me.role, "OPERATOR");
  const [collections, setCollections] = useState<KnowledgeCollection[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [mode, setMode] = useState<"file" | "text" | "url">("file");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [results, setResults] = useState<string[]>([]);
  const [open, setOpen] = useState<Record<string, { text: string }[] | "loading">>({});
  const [question, setQuestion] = useState("");
  const [onlyThis, setOnlyThis] = useState(true);
  const [found, setFound] = useState<{ query: string; passages: Passage[] } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const current = collections.find((c) => c.id === selected) ?? null;

  const loadCollections = useCallback(async (keep?: string | null) => {
    const list = await api<KnowledgeCollection[]>("/knowledge/collections");
    setCollections(list);
    setSelected((cur) => (keep ?? cur) && list.some((c) => c.id === (keep ?? cur)) ? (keep ?? cur) : list[0]?.id ?? null);
  }, []);
  const loadDocs = useCallback(async (id: string) => setDocs(await api<KnowledgeDocument[]>(`/knowledge/collections/${id}/documents`)), []);

  useEffect(() => {
    const t = setTimeout(() => loadCollections().catch((e: Error) => setError(e.message)), 0);
    return () => clearTimeout(t);
  }, [loadCollections]);
  useEffect(() => {
    if (!selected) return;
    const t = setTimeout(() => loadDocs(selected).catch((e: Error) => setError(e.message)), 0);
    return () => clearTimeout(t);
  }, [selected, loadDocs]);

  const run = async (fn: () => Promise<void>) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => {
    await loadCollections(selected);
    if (selected) await loadDocs(selected);
  };

  async function createCollection(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    await run(async () => {
      const c = await api<KnowledgeCollection>("/knowledge/collections", { method: "POST", json: { name: f.get("name"), description: String(f.get("description") ?? "") || undefined } });
      form.reset();
      await loadCollections(c.id);
    });
  }

  async function removeCollection(c: KnowledgeCollection) {
    if (!confirm(`Delete the collection "${c.name}" and all ${c.documentCount} document(s) in it? Agents lose access to them. This cannot be undone.`)) return;
    await run(async () => {
      await api(`/knowledge/collections/${c.id}`, { method: "DELETE" });
      setNotice(`"${c.name}" was deleted.`);
      setFound(null);
      await loadCollections(null);
    });
  }

  async function uploadFiles(files: File[]) {
    if (!selected || !files.length) return;
    setResults([]);
    await run(async () => {
      const lines: string[] = [];
      for (const file of files) {
        try {
          if (file.size > MAX_FILE_MB * 1024 * 1024) throw new Error(`too large (limit ${MAX_FILE_MB} MB)`);
          const d = await api<KnowledgeDocument>(`/knowledge/collections/${selected}/documents`, { method: "POST", json: { fileName: file.name, data: await readAsDataUrl(file) } });
          lines.push(`✓ ${file.name}: ${d.chunkCount} passage(s)`);
        } catch (e) {
          lines.push(`✗ ${file.name}: ${(e as Error).message}`);
        }
        setResults([...lines]);
      }
      await refresh();
    });
  }

  async function addTextOrUrl(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selected) return;
    const form = e.currentTarget;
    const f = new FormData(form);
    await run(async () => {
      const body = mode === "text" ? { title: f.get("title"), text: f.get("text") } : { url: f.get("url"), title: String(f.get("title") ?? "") || undefined };
      const d = await api<KnowledgeDocument>(`/knowledge/collections/${selected}/documents`, { method: "POST", json: body });
      form.reset();
      setNotice(`Added "${d.title}" (${d.chunkCount} passage${d.chunkCount === 1 ? "" : "s"}).`);
      await refresh();
    });
  }

  async function removeDoc(d: KnowledgeDocument) {
    if (!confirm(`Delete "${d.title}"? Agents can no longer find anything from it.`)) return;
    await run(async () => {
      await api(`/knowledge/documents/${d.id}`, { method: "DELETE" });
      await refresh();
    });
  }

  async function toggle(d: KnowledgeDocument) {
    if (open[d.id]) return setOpen((o) => omit(o, d.id));
    setOpen((o) => ({ ...o, [d.id]: "loading" }));
    try {
      const full = await api<{ chunks: { text: string }[] }>(`/knowledge/documents/${d.id}`);
      setOpen((o) => ({ ...o, [d.id]: full.chunks }));
    } catch (e) {
      setError((e as Error).message);
      setOpen((o) => omit(o, d.id));
    }
  }

  async function trySearch(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const query = question.trim();
    if (query.length < 2) return;
    await run(async () => {
      const passages = await api<Passage[]>("/knowledge/search", { method: "POST", json: { query, ...(onlyThis && selected ? { collectionIds: [selected] } : {}) } });
      setFound({ query, passages });
    });
  }

  return (
    <div className="space-y-4">
      <ErrorBox error={error} />
      <Notice text={notice} />
      <div className="grid gap-4 md:grid-cols-[17rem_1fr]">
        <aside className="space-y-3">
          <section className="card !p-3">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-medium"><BookOpen size={16} /> Collections</h2>
            {collections.length === 0 ? (
              <p className="py-2 text-xs text-zinc-500">No collections yet. A collection is a group of documents on one topic, for example &ldquo;HR policies&rdquo;.</p>
            ) : (
              <ul className="space-y-1">
                {collections.map((c) => (
                  <li key={c.id}>
                    <button
                      onClick={() => { setSelected(c.id); setFound(null); setResults([]); }}
                      className={`w-full rounded-lg px-3 py-2 text-left text-sm ${c.id === selected ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
                    >
                      <span className="block font-medium">{c.name}</span>
                      <span className="text-xs text-zinc-500">{c.documentCount} document{c.documentCount === 1 ? "" : "s"} · {c.chunkCount} passages</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {canAdd && (
              <form onSubmit={createCollection} className="mt-3 space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800">
                <input className="input" name="name" placeholder="New collection name" minLength={2} maxLength={60} required aria-label="Collection name" />
                <input className="input" name="description" placeholder="What is in it (optional)" maxLength={300} aria-label="Collection description" />
                <button className="btn w-full" disabled={busy}><Plus size={16} /> Create</button>
              </form>
            )}
          </section>
        </aside>

        <div className="space-y-4">
          {!current ? (
            <section className="card"><Empty>Create a collection on the left, then add documents to it.</Empty></section>
          ) : (
            <>
              <section className="card">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-medium">{current.name}</h2>
                  {hasRole(me.role, "ADMIN") && <button className="btn-ghost text-red-600" onClick={() => removeCollection(current)}><Trash2 size={14} /> Delete collection</button>}
                </div>
                {current.description && <p className="mb-2 text-sm text-zinc-500">{current.description}</p>}
                <p className="mb-3 text-xs text-zinc-500">Agents search only the collections ticked in their own settings (Agents → an agent → Edit → &ldquo;Company knowledge this agent may search&rdquo;).</p>

                <form onSubmit={trySearch} className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-60 flex-1">
                    <Search size={15} className="absolute top-2.5 left-3 text-zinc-400" />
                    <input className="input !pl-9" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="Try a question: what would an agent find?" aria-label="Try a search" />
                  </div>
                  <label className="flex items-center gap-1.5 text-xs text-zinc-500"><input type="checkbox" checked={onlyThis} onChange={(e) => setOnlyThis(e.target.checked)} /> only this collection</label>
                  <button className="btn" disabled={busy || question.trim().length < 2}>Search</button>
                </form>

                {found && (
                  <div className="mt-3 space-y-2">
                    <p className="text-xs text-zinc-500">{found.passages.length ? `${found.passages.length} passage(s), best first. This is exactly what an agent would be given.` : "Nothing matched. Agents would find nothing either: try other words, or add a document that covers it."}</p>
                    {found.passages.map((p) => (
                      <div key={p.chunkId} className="rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">
                        <p className="mb-1 flex flex-wrap items-center gap-2 text-xs"><span className="font-medium">{p.documentTitle}</span><span className="badge">{p.collectionName}</span><span className="text-zinc-500">relevance {p.score}</span></p>
                        <p className="whitespace-pre-wrap"><Highlight text={p.text} query={found.query} /></p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {canAdd && (
                <section className="card">
                  <div className="mb-3 flex gap-1 text-sm">
                    {([["file", "Upload files", Upload], ["text", "Paste text", FileText], ["url", "Web page", Globe]] as const).map(([m, label, Icon]) => (
                      <button key={m} onClick={() => setMode(m)} className={`btn-ghost ${mode === m ? "!bg-indigo-50 !text-indigo-700 dark:!bg-indigo-950 dark:!text-indigo-300" : ""}`}><Icon size={15} /> {label}</button>
                    ))}
                  </div>
                  {mode === "file" ? (
                    <div>
                      <input ref={fileInput} type="file" accept={FILE_ACCEPT} multiple hidden onChange={(e) => { void uploadFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
                      <div
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => { e.preventDefault(); void uploadFiles([...e.dataTransfer.files]); }}
                        className="grid place-items-center gap-2 rounded-xl border-2 border-dashed border-zinc-300 p-6 text-center text-sm dark:border-zinc-700"
                      >
                        <Upload size={22} className="text-zinc-400" />
                        <p>Drop files here, or <button type="button" className="text-indigo-600 underline" onClick={() => fileInput.current?.click()} disabled={busy}>choose files</button></p>
                        <p className="text-xs text-zinc-500">PDF, Word (.docx), text, Markdown, CSV · up to {MAX_FILE_MB} MB each. Scanned PDFs (pictures only) cannot be read.</p>
                      </div>
                      {busy && <p className="mt-2 text-sm text-zinc-500">Reading and indexing…</p>}
                      {results.length > 0 && <ul className="mt-2 space-y-0.5 text-sm">{results.map((r, i) => <li key={i} className={r.startsWith("✗") ? "text-red-600" : "text-emerald-700 dark:text-emerald-400"}>{r}</li>)}</ul>}
                    </div>
                  ) : (
                    <form onSubmit={addTextOrUrl} className="space-y-2">
                      {mode === "text" ? (
                        <>
                          <input className="input" name="title" placeholder="Title, e.g. Refund policy" maxLength={150} required />
                          <textarea className="input min-h-32" name="text" placeholder="Paste the text here" required maxLength={600000} />
                        </>
                      ) : (
                        <>
                          <input className="input" name="url" type="url" placeholder="https://example.com/help/refunds" required />
                          <input className="input" name="title" placeholder="Title (optional: the page title is used)" maxLength={150} />
                          <p className="text-xs text-zinc-500">The page is read once and saved. It is not updated if the page changes. Private and internal addresses are blocked.</p>
                        </>
                      )}
                      <button className="btn" disabled={busy}>{busy ? "Adding…" : "Add"}</button>
                    </form>
                  )}
                </section>
              )}

              <section className="card">
                <h3 className="mb-2 text-sm font-medium">Documents ({docs.length})</h3>
                {docs.length === 0 ? <Empty>No documents yet.</Empty> : (
                  <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
                    {docs.map((d) => {
                      const preview = open[d.id];
                      return (
                        <li key={d.id} className="py-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <button className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => toggle(d)} aria-expanded={!!preview}>
                              {preview ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                              <span className="truncate font-medium">{d.title}</span>
                            </button>
                            <span className="badge">{SOURCE_LABEL[d.source]}</span>
                            <span className="text-xs text-zinc-500">{d.chunkCount} passages · {sizeText(d.sizeBytes)} · {timeAgo(d.createdAt)}</span>
                            {canAdd && <button className="btn-ghost !px-2 text-red-600" onClick={() => removeDoc(d)} aria-label={`Delete ${d.title}`}><Trash2 size={14} /></button>}
                          </div>
                          {d.sourceUrl && <p className="ml-6 truncate text-xs text-zinc-500">{d.sourceUrl}</p>}
                          {preview === "loading" && <p className="ml-6 mt-1 text-xs text-zinc-500">Loading…</p>}
                          {Array.isArray(preview) && (
                            <div className="mt-2 ml-6 space-y-1.5">
                              <p className="text-xs text-zinc-500">First passages, as agents see them:</p>
                              {preview.map((c, i) => <p key={i} className="max-h-32 overflow-auto rounded bg-zinc-50 p-2 text-xs whitespace-pre-wrap dark:bg-zinc-950">{c.text}</p>)}
                              {d.chunkCount > preview.length && <p className="text-xs text-zinc-500">…and {d.chunkCount - preview.length} more.</p>}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ memory */

const KIND_STYLE = { fact: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300", decision: "bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300", preference: "bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300" } as const;

function MemoryTab({ onUnverified }: { onUnverified: (n: number) => void }) {
  const me = useSession();
  const canAdd = hasRole(me.role, "OPERATOR");
  const canReview = hasRole(me.role, "REVIEWER");
  const [items, setItems] = useState<MemoryItem[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [q, setQ] = useState("");
  const [scope, setScope] = useState("");
  const [state, setState] = useState("");
  const [newScope, setNewScope] = useState("company");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (q.trim()) params.set("q", q.trim());
    if (scope) params.set("scope", scope);
    if (state) params.set("verified", state === "verified" ? "true" : "false");
    const list = await api<MemoryItem[]>(`/memory?${params}`);
    setItems(list);
    setLoaded(true);
    const unverified = await api<MemoryItem[]>("/memory?verified=false");
    onUnverified(unverified.length);
  }, [q, scope, state, onUnverified]);

  useEffect(() => {
    const t = setTimeout(() => load().catch((e: Error) => setError(e.message)), q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q]);
  useEffect(() => {
    const t = setTimeout(() => api<Agent[]>("/agents").then(setAgents).catch(() => {}), 0);
    return () => clearTimeout(t);
  }, []);

  const act = async (fn: () => Promise<unknown>) => {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    await act(async () => {
      await api("/memory", { method: "POST", json: { content: f.get("content"), kind: f.get("kind"), scope: newScope, ...(newScope === "agent" ? { agentId: f.get("agentId") } : {}) } });
      form.reset();
    });
  }

  return (
    <div className="space-y-4">
      <ErrorBox error={error} />
      <p className="text-sm text-zinc-500">
        Short notes that agents can recall: facts, decisions and preferences. Agents with the &ldquo;Save to shared memory&rdquo; tool add notes too. <b>Notes saved by an agent are unverified</b>: only that agent sees them until a person confirms them here.
      </p>

      {canAdd && (
        <form onSubmit={add} className="card space-y-2">
          <textarea className="input min-h-16" name="content" placeholder="Add a note, e.g. Our fiscal year starts on 1 April." minLength={5} maxLength={MAX_NOTE} required aria-label="New note" />
          <div className="flex flex-wrap items-center gap-2">
            <select className="input w-auto" name="kind" defaultValue="fact" aria-label="Kind"><option value="fact">Fact</option><option value="decision">Decision</option><option value="preference">Preference</option></select>
            <select className="input w-auto" value={newScope} onChange={(e) => setNewScope(e.target.value)} aria-label="Who can recall it"><option value="company">All agents (company)</option><option value="agent">One agent only</option></select>
            {newScope === "agent" && <select className="input w-auto" name="agentId" required aria-label="Agent">{agents.filter((a) => a.status !== "RETIRED").map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>}
            <button className="btn ml-auto"><Plus size={16} /> Add note</button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-52 flex-1">
          <Search size={15} className="absolute top-2.5 left-3 text-zinc-400" />
          <input className="input !pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes" aria-label="Search notes" />
        </div>
        <select className="input w-auto" value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Filter by who can recall it"><option value="">All notes</option><option value="company">Company</option><option value="agent">One agent</option></select>
        <select className="input w-auto" value={state} onChange={(e) => setState(e.target.value)} aria-label="Filter by status"><option value="">Any status</option><option value="unverified">Unverified</option><option value="verified">Verified</option></select>
      </div>

      {!loaded ? <Empty>Loading…</Empty> : items.length === 0 ? <Empty>{q || scope || state ? "No notes match." : "No notes yet."}</Empty> : (
        <ul className="space-y-2">
          {items.map((m) => (
            <li key={m.id} className={`card !p-3 ${m.verified ? "" : "!border-amber-300 dark:!border-amber-800"}`}>
              {editing?.id === m.id ? (
                <div className="space-y-2">
                  <textarea className="input min-h-16" value={editing.text} maxLength={MAX_NOTE} onChange={(e) => setEditing({ id: m.id, text: e.target.value })} aria-label="Edit note" />
                  <div className="flex justify-end gap-2">
                    <button className="btn-ghost" onClick={() => setEditing(null)}><X size={14} /> Cancel</button>
                    <button className="btn" disabled={editing.text.trim().length < 5} onClick={() => act(async () => { await api(`/memory/${m.id}`, { method: "PATCH", json: { content: editing.text } }); setEditing(null); })}>Save</button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="text-sm whitespace-pre-wrap">{m.content}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    <span className={`badge ${KIND_STYLE[m.kind]}`}>{m.kind}</span>
                    <span className="badge">{m.scope === "agent" ? `only ${m.agentName ?? "one agent"}` : "company"}</span>
                    {m.verified ? <span className="badge bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">verified</span> : <span className="badge bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">unverified</span>}
                    <span className="text-zinc-500">{m.source === "agent" ? `saved by ${m.createdByAgentName ?? "an agent"}` : "added by a person"} · {timeAgo(m.updatedAt)}</span>
                    <span className="ml-auto flex gap-1">
                      {canReview && !m.verified && <button className="btn-ghost !py-1 text-emerald-700" onClick={() => act(() => api(`/memory/${m.id}`, { method: "PATCH", json: { verified: true } }))}><Check size={14} /> Confirm</button>}
                      {canReview && <button className="btn-ghost !py-1" onClick={() => setEditing({ id: m.id, text: m.content })}><Pencil size={14} /> Edit</button>}
                      {canReview && <button className="btn-ghost !py-1 text-red-600" onClick={() => confirm("Delete this note? Agents will no longer recall it.") && act(() => api(`/memory/${m.id}`, { method: "DELETE" }))}><Trash2 size={14} /> Delete</button>}
                    </span>
                  </div>
                  {!m.verified && <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">An agent saved this. {m.scope === "company" ? "Only that agent can recall it until you confirm it. Check it is correct and safe to share." : "Only that agent can recall it."}</p>}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ page */

export default function MemoryPage() {
  const [tab, setTab] = useState<"knowledge" | "memory">("knowledge");
  const [unverified, setUnverified] = useState(0);
  // The count is also fetched when the page opens, so the badge is right before the memory tab is visited.
  useEffect(() => {
    const t = setTimeout(() => api<MemoryItem[]>("/memory?verified=false").then((l) => setUnverified(l.length)).catch(() => {}), 0);
    return () => clearTimeout(t);
  }, []);
  const onUnverified = useCallback((n: number) => setUnverified(n), []);

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageHeader title="Memory & knowledge" subtitle="Company documents agents can search, and notes they remember. You decide what they can see." />
      <div className="flex gap-1 border-b border-zinc-200 dark:border-zinc-800" role="tablist">
        {([["knowledge", "Knowledge", BookOpen], ["memory", "Shared memory", Brain]] as const).map(([t, label, Icon]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={`-mb-px flex items-center gap-2 border-b-2 px-4 py-2 text-sm font-medium ${tab === t ? "border-indigo-600 text-indigo-700 dark:text-indigo-300" : "border-transparent text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"}`}>
            <Icon size={16} /> {label}
            {t === "memory" && unverified > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-xs text-white">{unverified}</span>}
          </button>
        ))}
      </div>
      {tab === "knowledge" ? <KnowledgeTab /> : <MemoryTab onUnverified={onUnverified} />}
    </div>
  );
}
