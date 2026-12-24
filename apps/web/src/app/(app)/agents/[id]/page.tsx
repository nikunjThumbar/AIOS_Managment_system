"use client";

import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Pause, Play, Archive, Send, RotateCcw, Trash, Plus, MessageSquare, Globe, ImagePlus, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { MessageImages } from "@/components/message-images";
import { MAX_IMAGES, checkImage, readAsDataUrl } from "@/lib/images";
import { api, hasRole } from "@/lib/api";
import { useSession } from "@/components/session";
import { ErrorBox, Empty } from "@/components/ui";
import { AgentConfigFields, readConfig } from "@/components/agent-config-form";
import {
  AGENT_TOOLS, STATUS_STYLE, metaLine, timeAgo,
  type Agent, type AgentStatus, type AiModel, type DataSource, type KnowledgeCollection, type ConversationDetail, type ConversationSummary, type RunResult, type Source, type ResearchStep,
  type Integration,
} from "@/lib/types";

type Msg = { id?: string; rating?: number | null; role: "user" | "assistant"; content: string; meta?: string; sources?: Source[]; steps?: ResearchStep[]; images?: string[] };
type Pending = { file: File; preview: string };

const NEXT: Record<AgentStatus, { to: AgentStatus; label: string; icon: React.ElementType }[]> = {
  DRAFT: [{ to: "ACTIVE", label: "Activate", icon: Play }, { to: "RETIRED", label: "Retire", icon: Archive }],
  ACTIVE: [{ to: "PAUSED", label: "Pause", icon: Pause }, { to: "RETIRED", label: "Retire", icon: Archive }],
  PAUSED: [{ to: "ACTIVE", label: "Resume", icon: Play }, { to: "RETIRED", label: "Retire", icon: Archive }],
  RETIRED: [],
};

export default function AgentDetail() {
  const { id } = useParams<{ id: string }>();
  const me = useSession();
  const canEdit = hasRole(me.role, "OPERATOR");
  const [agent, setAgent] = useState<Agent | null>(null);
  const [models, setModels] = useState<AiModel[]>([]);
  const [dataSources, setDataSources] = useState<DataSource[]>([]);
  const [collections, setCollections] = useState<KnowledgeCollection[]>([]);
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [chat, setChat] = useState<Msg[]>([]);
  const [running, setRunning] = useState(false);
  const [pending, setPending] = useState<Pending[]>([]); // images chosen or pasted, not sent yet
  const fileInput = useRef<HTMLInputElement>(null);
  const [convos, setConvos] = useState<ConversationSummary[]>([]);
  const router = useRouter();
  const convoId = useSearchParams().get("c"); // the open chat lives in the URL, so it can be linked and reopened
  const endRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    () => Promise.all([api<Agent>(`/agents/${id}`), api<AiModel[]>("/models"), api<DataSource[]>("/data-sources"), api<KnowledgeCollection[]>("/knowledge/collections"), api<Integration[]>("/integrations")]).then(([a, m, d, k, n]) => { setAgent(a); setModels(m); setDataSources(d); setCollections(k); setIntegrations(n); }),
    [id],
  );
  const loadConvos = useCallback(
    () => api<ConversationSummary[]>(`/conversations?agentId=${id}`).then(setConvos),
    [id],
  );
  useEffect(() => { load().catch((e: Error) => setError(e.message)); }, [load]);
  useEffect(() => { loadConvos().catch((e: Error) => setError(e.message)); }, [loadConvos]);

  // Open the chat named in the URL (or an empty one).
  useEffect(() => {
    if (!convoId) {
      setChat([]); // eslint-disable-line react-hooks/set-state-in-effect -- reset when leaving a chat
      return;
    }
    let cancelled = false;
    api<ConversationDetail>(`/conversations/${convoId}`)
      .then((c) => {
        if (!cancelled) setChat(c.messages.map((m) => ({ id: m.id, rating: m.rating, role: m.role, content: m.content, meta: m.meta ? metaLine(m.meta) : undefined, sources: m.meta?.sources, steps: m.meta?.steps, images: Array.isArray(m.attachments) ? m.attachments : undefined })));
      })
      .catch((e: Error) => setError(e.message));
    return () => { cancelled = true; };
  }, [convoId]);

  const openChat = (cid: string | null) => router.replace(cid ? `/agents/${id}?c=${cid}` : `/agents/${id}`, { scroll: false });

  async function deleteChat(cid: string) {
    if (!confirm("Delete this chat? This cannot be undone.")) return;
    setError("");
    try {
      await api(`/conversations/${cid}`, { method: "DELETE" });
      if (cid === convoId) openChat(null);
      await loadConvos();
    } catch (e) { setError((e as Error).message); }
  }
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chat]);

  async function act(fn: () => Promise<unknown>) {
    setError("");
    try { await fn(); await load(); } catch (e) { setError((e as Error).message); }
  }

  function changeStatus(to: AgentStatus) {
    if (to === "RETIRED" && !confirm("Retiring is permanent. Continue?")) return;
    act(() => api(`/agents/${id}/status`, { method: "POST", json: { status: to } }));
  }

  function saveVersion(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = readConfig(e);
    act(async () => { await api(`/agents/${id}/versions`, { method: "POST", json: body }); setEditing(false); });
  }

  async function addImages(files: File[]) {
    const problems = files.map(checkImage).filter(Boolean);
    if (problems.length) setError(problems.join(". "));
    const ok = files.filter((f) => !checkImage(f));
    const room = MAX_IMAGES - pending.length;
    if (ok.length > room) setError(`You can send up to ${MAX_IMAGES} images per message.`);
    const added = await Promise.all(ok.slice(0, Math.max(0, room)).map(async (file) => ({ file, preview: await readAsDataUrl(file) })));
    setPending((p) => [...p, ...added]);
  }

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const text = String(new FormData(form).get("message") ?? "").trim();
    if (!text && !pending.length) return;
    setRunning(true);
    setError("");
    let attachmentIds: string[] = [];
    try {
      // Upload images first; the run refers to them by id.
      attachmentIds = await Promise.all(
        pending.map((p) => api<{ id: string }>("/attachments", { method: "POST", json: { fileName: p.file.name, data: p.preview } }).then((a) => a.id)),
      );
    } catch (err) {
      setError((err as Error).message);
      setRunning(false);
      return;
    }
    const message = text || "Please look at this image.";
    form.reset();
    setPending([]);
    const history: Msg[] = [...chat, { role: "user", content: message, images: attachmentIds }];
    setChat(history);
    try {
      const r = await api<RunResult>(`/agents/${id}/run`, {
        method: "POST",
        json: { message, ...(convoId && { conversationId: convoId }), ...(attachmentIds.length && { attachmentIds }) },
      });
      setChat([...history, { id: r.messageId, role: "assistant", content: r.text, meta: metaLine(r), sources: r.sources, steps: r.steps, images: r.images }]);
      if (r.conversationId !== convoId) openChat(r.conversationId);
      loadConvos().catch(() => {});
    } catch (err) {
      setError((err as Error).message);
      setChat(chat);
    } finally { setRunning(false); }
  }

  if (!agent) return error ? <ErrorBox error={error} /> : <Empty>Loading…</Empty>;
  const current = agent.versions?.find((v) => v.id === agent.currentVersionId);
  const runnable = agent.status === "DRAFT" || agent.status === "ACTIVE";

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <Link href="/agents" className="btn-ghost -ml-3"><ArrowLeft size={16} /> All agents</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-3 text-2xl font-semibold">{agent.name} <span className={`badge ${STATUS_STYLE[agent.status]}`}>{agent.status}</span></h1>
          <p className="text-sm text-zinc-500">{agent.role}{agent.description ? ` · ${agent.description}` : ""}</p>
        </div>
        {canEdit && (
          <div className="flex gap-2">
            {NEXT[agent.status].map((n) => (
              <button key={n.to} className={n.to === "RETIRED" ? "btn-ghost text-red-600" : "btn"} onClick={() => changeStatus(n.to)}>
                <n.icon size={16} /> {n.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <ErrorBox error={error} />

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-2">
          <section className="card">
            <div className="mb-2 flex items-center justify-between">
              <h2 className="font-medium">Chats</h2>
              {runnable && canEdit && <button className="btn-ghost" onClick={() => openChat(null)}><Plus size={14} /> New chat</button>}
            </div>
            {convos.length === 0 ? <p className="py-2 text-sm text-zinc-500">No saved chats yet. Your conversations are saved here automatically.</p> : (
              <ul className="max-h-64 space-y-0.5 overflow-y-auto">
                {convos.map((c) => (
                  <li key={c.id} className={`group flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ${c.id === convoId ? "bg-indigo-50 dark:bg-indigo-950" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
                    <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => openChat(c.id)}>
                      <MessageSquare size={14} className="shrink-0 text-zinc-400" />
                      <span className="truncate">{c.title}</span>
                      <span className="ml-auto shrink-0 text-xs text-zinc-500">{timeAgo(c.updatedAt)}</span>
                    </button>
                    <button className="text-zinc-400 opacity-0 group-hover:opacity-100 hover:text-red-600" onClick={() => deleteChat(c.id)} aria-label={`Delete chat ${c.title}`}>
                      <Trash size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-medium">Configuration <span className="badge ml-1">v{current?.version}</span></h2>
              {canEdit && agent.status !== "RETIRED" && !editing && <button className="btn-ghost" onClick={() => setEditing(true)}>Edit</button>}
            </div>
            {editing && current ? (
              <form onSubmit={saveVersion} className="space-y-3">
                <AgentConfigFields models={models} dataSources={dataSources} collections={collections} integrations={integrations} defaults={{
                  instructions: current.instructions, aiModelId: current.aiModelId,
                  temperature: current.temperature ?? undefined, maxOutputTokens: current.maxOutputTokens ?? undefined, webSearch: current.webSearch, reasoning: current.reasoning ?? undefined, tools: current.tools ?? [], fallbackModelIds: current.fallbackModelIds ?? [],
                  maxCostUsd: current.maxCostUsd ?? undefined, maxSteps: current.maxSteps ?? undefined, maxRuntimeSec: current.maxRuntimeSec ?? undefined,
                  allowedEmailDomains: current.allowedEmailDomains ?? [], allowedApiHosts: current.allowedApiHosts ?? [],
                  approveAllActions: current.approveAllActions, dataSourceIds: current.dataSourceIds ?? [], knowledgeCollectionIds: current.knowledgeCollectionIds ?? [], integrationIds: current.integrationIds ?? [],
                }} />
                <input className="input" name="changeNote" placeholder="What changed? (optional)" aria-label="Change note" />
                <div className="flex justify-end gap-2">
                  <button type="button" className="btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
                  <button className="btn">Save as v{(agent.versions?.[0]?.version ?? 0) + 1}</button>
                </div>
              </form>
            ) : current && (
              <dl className="space-y-2 text-sm">
                <div><dt className="text-xs text-zinc-500">Model</dt><dd>{current.aiModel.displayName}</dd></div>
                <div><dt className="text-xs text-zinc-500">Backup models</dt><dd>{(current.fallbackModelIds ?? []).map((id) => models.find((m) => m.id === id)?.displayName ?? "deleted model").join(" → ") || "None"}</dd></div>
                <div><dt className="text-xs text-zinc-500">Tools</dt><dd>{[...(current.tools ?? []).map((t) => AGENT_TOOLS.find((x) => x.name === t)?.label ?? t), ...(current.webSearch ? ["Built-in web search (main model)"] : [])].join(", ") || "None"}</dd></div>
                <div><dt className="text-xs text-zinc-500">Reasoning effort</dt><dd className="capitalize">{current.reasoning ?? "model default"}</dd></div>
                <div><dt className="text-xs text-zinc-500">Policy</dt><dd>{[
                  current.allowedEmailDomains?.length && `emails only to ${current.allowedEmailDomains.join(", ")}`,
                  current.allowedApiHosts?.length && `APIs only at ${current.allowedApiHosts.join(", ")}`,
                  current.approveAllActions && "everything needs approval",
                  current.dataSourceIds?.length && `data: ${current.dataSourceIds.map((sid) => dataSources.find((d) => d.id === sid)?.name ?? "removed source").join(", ")}`,
                  current.integrationIds?.length && `connected: ${current.integrationIds.map((iid) => integrations.find((x) => x.id === iid)?.name ?? "removed").join(", ")}`,
                  current.knowledgeCollectionIds?.length && `knowledge: ${current.knowledgeCollectionIds.map((cid) => collections.find((c) => c.id === cid)?.name ?? "removed collection").join(", ")}`,
                ].filter(Boolean).join(" · ") || "Standard (risky actions need approval)"}</dd></div>
                <div><dt className="text-xs text-zinc-500">Limits</dt><dd>{[
                  current.maxCostUsd != null && `$${current.maxCostUsd} per run`,
                  current.maxSteps != null && `${current.maxSteps} tool steps`,
                  current.maxRuntimeSec != null && `${current.maxRuntimeSec}s`,
                ].filter(Boolean).join(" · ") || "None"}</dd></div>
                <div><dt className="text-xs text-zinc-500">Temperature / max tokens</dt><dd>{current.temperature ?? "default"} / {current.maxOutputTokens ?? "default"}</dd></div>
                <div><dt className="text-xs text-zinc-500">Instructions</dt><dd className="whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">{current.instructions}</dd></div>
              </dl>
            )}
          </section>

          <section className="card">
            <h2 className="mb-2 font-medium">Version history</h2>
            <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
              {agent.versions?.map((v) => (
                <li key={v.id} className="flex items-center justify-between gap-2 py-2">
                  <div>
                    <p>v{v.version} · {v.aiModel.displayName} {v.id === agent.currentVersionId && <span className="badge ml-1">current</span>}</p>
                    <p className="text-xs text-zinc-500">{v.changeNote ?? "No note"} · {new Date(v.createdAt).toLocaleString()}</p>
                  </div>
                  {canEdit && agent.status !== "RETIRED" && v.id !== agent.currentVersionId && (
                    <button className="btn-ghost" onClick={() => act(() => api(`/agents/${id}/versions/${v.id}/activate`, { method: "POST" }))}>
                      <RotateCcw size={14} /> Roll back
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section className="card flex h-[600px] flex-col lg:col-span-3">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-medium">Playground</h2>
            {convoId && <span className="truncate text-xs text-zinc-500">{convos.find((c) => c.id === convoId)?.title}</span>}
          </div>
          <div className="flex-1 space-y-3 overflow-y-auto">
            {chat.length === 0 && <Empty>{runnable ? "Send a message to test this agent. Every call is logged with its tokens and cost." : `This agent is ${agent.status.toLowerCase()} and cannot run.`}</Empty>}
            {chat.map((m, i) => (
              <div key={i} className={m.role === "user" ? "ml-10 rounded-xl bg-indigo-600 px-3 py-2 text-sm text-white" : "mr-10 rounded-xl bg-zinc-100 px-3 py-2 text-sm dark:bg-zinc-800"}>
                {m.images && <MessageImages ids={m.images} generated={m.role === "assistant"} />}
                <p className="whitespace-pre-wrap">{m.content}</p>
                {m.steps && m.steps.length > 0 && (
                  <details className="mt-2 border-t border-zinc-200 pt-2 text-xs dark:border-zinc-700">
                    <summary className="cursor-pointer font-medium text-zinc-500">Tool steps ({m.steps.length})</summary>
                    <ol className="mt-1 space-y-0.5 pl-1">
                      {m.steps.map((st, j) => (
                        <li key={j} className={st.ok ? "text-zinc-600 dark:text-zinc-400" : "text-red-600"}>
                          {({ web_search: "Searched", read_page: "Read", wikipedia: "Wikipedia", create_image: "Created image" } as Record<string, string>)[st.tool] ?? st.tool}: <span className="break-all">{st.input}</span>
                          {st.detail && <span className="text-zinc-500"> — {st.detail}</span>}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
                {m.sources && m.sources.length > 0 && (
                  <div className="mt-2 border-t border-zinc-200 pt-2 dark:border-zinc-700">
                    <p className="mb-1 flex items-center gap-1 text-xs font-medium text-zinc-500"><Globe size={12} /> Sources</p>
                    <ol className="list-decimal space-y-0.5 pl-5 text-xs">
                      {m.sources.map((s) => (
                        <li key={s.url}>
                          <a href={s.url} target="_blank" rel="noopener noreferrer" className="text-indigo-600 hover:underline dark:text-indigo-400">
                            {s.title || new URL(s.url).hostname}
                          </a>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
                {m.meta && <p className="mt-1 text-xs text-zinc-500">{m.meta}</p>}
                {m.id && m.role === "assistant" && canEdit && (
                  <div className="mt-1 flex gap-1" aria-label="Rate this reply">
                    {([[1, ThumbsUp, "Good reply"], [-1, ThumbsDown, "Bad reply"]] as const).map(([v, Icon, label]) => (
                      <button key={v} title={label} aria-label={label} aria-pressed={m.rating === v}
                        onClick={() => {
                          const next = m.rating === v ? 0 : v;
                          api(`/conversations/messages/${m.id}/rating`, { method: "POST", json: { rating: next } })
                            .then(() => setChat((c) => c.map((x) => (x.id === m.id ? { ...x, rating: next || null } : x))))
                            .catch((e: Error) => setError(e.message));
                        }}
                        className={`rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 ${m.rating === v ? (v === 1 ? "text-emerald-600" : "text-red-600") : "text-zinc-400"}`}>
                        <Icon size={14} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {running && <p className="text-sm text-zinc-500">Thinking…</p>}
            <div ref={endRef} />
          </div>
          {canEdit && runnable && (
            <form onSubmit={send} className="mt-3 space-y-2">
              {pending.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {pending.map((p, i) => (
                    <div key={i} className="relative">
                      {/* eslint-disable-next-line @next/next/no-img-element -- local preview of a file not uploaded yet */}
                      <img src={p.preview} alt={p.file.name} className="size-16 rounded-lg border border-zinc-200 object-cover dark:border-zinc-700" />
                      <button type="button" onClick={() => setPending(pending.filter((_, j) => j !== i))} aria-label={`Remove ${p.file.name}`}
                        className="absolute -top-1.5 -right-1.5 rounded-full bg-zinc-800 p-0.5 text-white"><X size={12} /></button>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex gap-2">
                <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden
                  onChange={(e) => { addImages([...(e.target.files ?? [])]); e.target.value = ""; }} />
                <button type="button" className="btn-ghost !px-2.5" disabled={running || pending.length >= MAX_IMAGES} onClick={() => fileInput.current?.click()}
                  aria-label="Attach images" title="Attach images (or paste one into the message box)"><ImagePlus size={18} /></button>
                <input className="input" name="message" placeholder={pending.length ? "Ask about the image…" : "Message the agent… (paste an image to attach it)"}
                  autoComplete="off" disabled={running} aria-label="Message"
                  onPaste={(e) => {
                    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
                    if (files.length) { e.preventDefault(); addImages(files); }
                  }} />
                <button className="btn" disabled={running} aria-label="Send"><Send size={16} /></button>
              </div>
            </form>
          )}
        </section>
      </div>
    </div>
  );
}
