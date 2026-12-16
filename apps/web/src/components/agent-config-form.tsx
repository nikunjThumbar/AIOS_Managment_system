"use client";

import type { FormEvent } from "react";
import type { AiModel } from "@/lib/types";

export interface AgentConfig {
  instructions: string; aiModelId: string; temperature?: number; maxOutputTokens?: number; webSearch?: boolean; reasoning?: string;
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
          <option value="low">Low (fastest)</option>
          <option value="medium">Medium</option>
          <option value="high">High (deepest, slowest)</option>
        </select>
        <p className="mt-1 text-xs text-zinc-500">How long the model thinks before answering. Applies to Gemini models.</p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="webSearch" defaultChecked={defaults?.webSearch} className="mt-0.5" />
        <span>
          <span className="font-medium">Search the web</span>
          <span className="block text-xs text-zinc-500">Live Google Search for current facts, with links to sources. Needs a Google Gemini model.</span>
        </span>
      </label>
    </>
  );
}

/** Reads a form into a JSON body, dropping blanks and converting number fields. */
export function readConfig(e: FormEvent<HTMLFormElement>) {
  const out: Record<string, string | number | boolean> = {};
  const form = new FormData(e.currentTarget);
  // Unchecked boxes are absent from FormData, so read the checkbox explicitly.
  if (e.currentTarget.elements.namedItem("webSearch")) out.webSearch = form.get("webSearch") === "on";
  for (const [k, v] of form) {
    if (v === "" || k === "webSearch") continue;
    out[k] = k === "temperature" || k === "maxOutputTokens" ? Number(v) : String(v);
  }
  return out;
}
