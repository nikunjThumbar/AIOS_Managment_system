"use client";

import type { FormEvent } from "react";
import { AGENT_TOOLS, type AiModel } from "@/lib/types";

export interface AgentConfig {
  instructions: string; aiModelId: string; temperature?: number; maxOutputTokens?: number; webSearch?: boolean; reasoning?: string; tools?: string[];
}

/** Shared fields for creating an agent and for saving a new version. */
export function AgentConfigFields({ models, defaults }: { models: AiModel[]; defaults?: Partial<AgentConfig> }) {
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
        <legend className="label">Research tools</legend>
        {AGENT_TOOLS.map((t) => (
          <label key={t.name} className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="tools" value={t.name} defaultChecked={defaults?.tools?.includes(t.name)} className="mt-0.5" />
            <span>
              <span className="font-medium">{t.label}</span>
              <span className="block text-xs text-zinc-500">{t.hint}</span>
            </span>
          </label>
        ))}
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="webSearch" defaultChecked={defaults?.webSearch} className="mt-0.5" />
          <span>
            <span className="font-medium">Google Search built into Gemini</span>
            <span className="block text-xs text-zinc-500">Gemini models only. On a free key this may hit quota limits; turn on billing in Google AI Studio to use it.</span>
          </span>
        </label>
        <p className="text-xs text-zinc-500">The model must support tool calling (Gemini, OpenAI, Claude and most custom APIs do).</p>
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
  for (const [k, v] of form) {
    if (v === "" || k === "webSearch" || k === "tools") continue;
    out[k] = k === "temperature" || k === "maxOutputTokens" ? Number(v) : String(v);
  }
  return out;
}
