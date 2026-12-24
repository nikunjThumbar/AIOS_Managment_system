"use client";

import type { FormEvent } from "react";
import Link from "next/link";
import { AGENT_TOOLS, RISK_STYLE, type AiModel, type DataSource, type KnowledgeCollection, type Integration } from "@/lib/types";

export interface AgentConfig {
  instructions: string; aiModelId: string; temperature?: number; maxOutputTokens?: number; webSearch?: boolean; reasoning?: string; tools?: string[]; fallbackModelIds?: string[];
  maxCostUsd?: number; maxSteps?: number; maxRuntimeSec?: number;
  allowedEmailDomains?: string[]; allowedApiHosts?: string[]; approveAllActions?: boolean; dataSourceIds?: string[]; knowledgeCollectionIds?: string[]; integrationIds?: string[];
}

/** "example.com, @acme.org, https://api.x.com/v1" → ["example.com", "acme.org", "api.x.com"] */
const cleanList = (text: string) =>
  [...new Set(text.split(/[\s,;]+/).map((s) => s.trim().toLowerCase().replace(/^@/, "").replace(/^https?:\/\//, "").replace(/[/?#].*$/, "")).filter(Boolean))];

const NUMBER_FIELDS = ["temperature", "maxOutputTokens", "maxCostUsd", "maxSteps", "maxRuntimeSec"];

/** Shared fields for creating an agent and for saving a new version. */
export function AgentConfigFields({ models, dataSources = [], collections = [], integrations = [], defaults }: { models: AiModel[]; dataSources?: DataSource[]; collections?: KnowledgeCollection[]; integrations?: Integration[]; defaults?: Partial<AgentConfig> }) {
  const usable = models.filter((m) => m.enabled && m.provider.enabled);
  return (
    <>
      <div>
        <label className="label" htmlFor="instructions">Instructions</label>
        <textarea className="input min-h-32" id="instructions" name="instructions" required defaultValue={defaults?.instructions} />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor="aiModelId">Model</label>
          <select className="input" id="aiModelId" name="aiModelId" required defaultValue={defaults?.aiModelId}>
            {usable.length === 0 && <option value="">No models: add one on the Models page</option>}
            {usable.map((m) => <option key={m.id} value={m.id}>{m.displayName} · {m.provider.name}</option>)}
          </select>
        </div>
        {[0, 1].map((i) => (
          <div key={i}>
            <label className="label" htmlFor={`fallback${i}`}>Backup model {i + 1}</label>
            <select className="input" id={`fallback${i}`} name="fallbackModelIds" defaultValue={defaults?.fallbackModelIds?.[i] ?? ""}>
              <option value="">None</option>
              {usable.map((m) => <option key={m.id} value={m.id}>{m.displayName} · {m.provider.name}</option>)}
            </select>
          </div>
        ))}
        <div>
          <label className="label" htmlFor="temperature">Temperature (0–2)</label>
          <input className="input" id="temperature" name="temperature" type="number" min={0} max={2} step={0.1} defaultValue={defaults?.temperature ?? ""} placeholder="Model default" />
        </div>
        <div>
          <label className="label" htmlFor="maxOutputTokens">Max output tokens</label>
          <input className="input" id="maxOutputTokens" name="maxOutputTokens" type="number" min={1} defaultValue={defaults?.maxOutputTokens ?? ""} placeholder="Model default" />
        </div>
      </div>
      <div className="sm:w-1/3">
        <label className="label" htmlFor="reasoning">Reasoning effort</label>
        <select className="input" id="reasoning" name="reasoning" defaultValue={defaults?.reasoning ?? ""}>
          <option value="">Model default</option>
          <option value="minimal">Minimal (fastest, Gemini Flash)</option>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High (deepest, slowest)</option>
        </select>
        <p className="mt-1 text-xs text-zinc-500">How long the model thinks before answering. Applies to Gemini models.</p>
      </div>
      <fieldset className="space-y-2">
        <legend className="label">Tools</legend>
        {AGENT_TOOLS.map((t) => (
          <label key={t.name} className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="tools" value={t.name} defaultChecked={defaults?.tools?.includes(t.name)} className="mt-0.5" />
            <span>
              <span className="font-medium">{t.label}</span>{" "}
              <span className={`badge ${RISK_STYLE[t.risk]}`}>{t.risk} risk</span>
              <span className="block text-xs text-zinc-500">{t.hint}</span>
            </span>
          </label>
        ))}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="webSearch" defaultChecked={defaults?.webSearch} className="mt-0.5" />
          <span>
            <span className="font-medium">Provider&apos;s built-in web search</span>
            <span className="block text-xs text-zinc-500">Gemini, or Groq GPT-OSS browser search. Used by the main model only; backup models use the research tools above. Heavy on free-tier quotas.</span>
          </span>
        </label>
        <p className="text-xs text-zinc-500">The model must support tool calling (Gemini, OpenAI, Claude and most custom APIs do).</p>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="label">Policy: what this agent may touch</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="allowedEmailDomains">Email only to these domains</label>
            <input className="input" id="allowedEmailDomains" name="allowedEmailDomains" defaultValue={defaults?.allowedEmailDomains?.join(", ") ?? ""} placeholder="Any domain. e.g. mycompany.com, partner.org" />
          </div>
          <div>
            <label className="label" htmlFor="allowedApiHosts">Call only these API hosts</label>
            <input className="input" id="allowedApiHosts" name="allowedApiHosts" defaultValue={defaults?.allowedApiHosts?.join(", ") ?? ""} placeholder="Any public host. e.g. api.stripe.com" />
          </div>
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="approveAllActions" defaultChecked={defaults?.approveAllActions} className="mt-0.5" />
          <span>
            <span className="font-medium">Approve everything</span>
            <span className="block text-xs text-zinc-500">API calls, database queries and file reads also wait for a person in the Control Center, not only emails and data changes.</span>
          </span>
        </label>
        <div>
          <p className="text-sm font-medium">Company data this agent may read</p>
          {dataSources.length === 0 ? (
            <p className="text-xs text-zinc-500">No data sources yet. An admin can add databases and folders on the <Link href="/security" className="underline">Security page</Link>.</p>
          ) : (
            dataSources.filter((d) => d.enabled).map((d) => (
              <label key={d.id} className="flex items-start gap-2 py-0.5 text-sm">
                <input type="checkbox" name="dataSourceIds" value={d.id} defaultChecked={defaults?.dataSourceIds?.includes(d.id)} className="mt-0.5" />
                <span><span className="font-medium">{d.name}</span> <span className="badge">{d.type}</span>{d.description && <span className="block text-xs text-zinc-500">{d.description}</span>}</span>
              </label>
            ))
          )}
          <p className="text-xs text-zinc-500">Also tick the matching tool above (Query company databases or Read company files).</p>
        </div>
        <div>
          <p className="text-sm font-medium">Company knowledge this agent may search</p>
          {collections.length === 0 ? (
            <p className="text-xs text-zinc-500">No document collections yet. Add documents on the <Link href="/memory" className="underline">Memory page</Link>.</p>
          ) : (
            collections.map((c) => (
              <label key={c.id} className="flex items-start gap-2 py-0.5 text-sm">
                <input type="checkbox" name="knowledgeCollectionIds" value={c.id} defaultChecked={defaults?.knowledgeCollectionIds?.includes(c.id)} className="mt-0.5" />
                <span><span className="font-medium">{c.name}</span> <span className="badge">{c.documentCount} doc{c.documentCount === 1 ? "" : "s"}</span>{c.description && <span className="block text-xs text-zinc-500">{c.description}</span>}</span>
              </label>
            ))
          )}
          <p className="text-xs text-zinc-500">Also tick &ldquo;Search company knowledge&rdquo; above. The agent can read only the collections ticked here.</p>
        </div>
        <div>
          <p className="text-sm font-medium">Connected systems this agent may use (up to 5)</p>
          {integrations.filter((i) => i.enabled).length === 0 ? (
            <p className="text-xs text-zinc-500">No integrations yet. Connect MCP servers or Slack on the <Link href="/integrations" className="underline">Integrations page</Link>.</p>
          ) : (
            integrations.filter((i) => i.enabled).map((i) => (
              <label key={i.id} className="flex items-start gap-2 py-0.5 text-sm">
                <input type="checkbox" name="integrationIds" value={i.id} defaultChecked={defaults?.integrationIds?.includes(i.id)} className="mt-0.5" />
                <span><span className="font-medium">{i.name}</span> <span className="badge">{i.type === "mcp" ? `MCP · ${i.tools.length} tool${i.tools.length === 1 ? "" : "s"}` : "Slack"}</span> {i.requireApproval && <span className="badge">needs approval</span>}</span>
              </label>
            ))
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend className="label">Limits (leave blank for no limit)</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="maxCostUsd">Max cost per run ($)</label>
            <input className="input" id="maxCostUsd" name="maxCostUsd" type="number" min={0.0001} step="any" defaultValue={defaults?.maxCostUsd ?? ""} placeholder="No limit" />
          </div>
          <div>
            <label className="label" htmlFor="maxSteps">Max tool steps (1–8)</label>
            <input className="input" id="maxSteps" name="maxSteps" type="number" min={1} max={8} defaultValue={defaults?.maxSteps ?? ""} placeholder="8" />
          </div>
          <div>
            <label className="label" htmlFor="maxRuntimeSec">Max run time (seconds)</label>
            <input className="input" id="maxRuntimeSec" name="maxRuntimeSec" type="number" min={5} max={600} defaultValue={defaults?.maxRuntimeSec ?? ""} placeholder="No limit" />
          </div>
        </div>
        <p className="mt-1 text-xs text-zinc-500">A run that reaches a limit is stopped and shows why.</p>
      </fieldset>
    </>
  );
}

/** Reads a form into a JSON body, dropping blanks and converting number fields. */
export function readConfig(e: FormEvent<HTMLFormElement>) {
  const out: Record<string, string | number | boolean | string[]> = {};
  const form = new FormData(e.currentTarget);
  // Unchecked boxes are absent from FormData, so read the checkboxes explicitly.
  if (e.currentTarget.elements.namedItem("webSearch")) out.webSearch = form.get("webSearch") === "on";
  if (e.currentTarget.elements.namedItem("tools")) out.tools = form.getAll("tools").map(String);
  if (e.currentTarget.elements.namedItem("approveAllActions")) out.approveAllActions = form.get("approveAllActions") === "on";
  // Lists are always sent (even empty), so clearing a field removes the restriction in the new version.
  for (const key of ["allowedEmailDomains", "allowedApiHosts"])
    if (e.currentTarget.elements.namedItem(key)) out[key] = cleanList(String(form.get(key) ?? ""));
  out.dataSourceIds = form.getAll("dataSourceIds").map(String);
  out.knowledgeCollectionIds = form.getAll("knowledgeCollectionIds").map(String);
  out.integrationIds = form.getAll("integrationIds").map(String);
  // Backup models: keep the chosen ones, in order, without blanks or repeats.
  if (e.currentTarget.elements.namedItem("fallbackModelIds"))
    out.fallbackModelIds = [...new Set(form.getAll("fallbackModelIds").map(String).filter(Boolean))];
  for (const [k, v] of form) {
    if (v === "" || ["webSearch", "tools", "fallbackModelIds", "approveAllActions", "allowedEmailDomains", "allowedApiHosts", "dataSourceIds", "knowledgeCollectionIds", "integrationIds"].includes(k)) continue;
    out[k] = NUMBER_FIELDS.includes(k) ? Number(v) : String(v);
  }
  return out;
}
