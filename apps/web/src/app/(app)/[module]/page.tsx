"use client";

import { notFound, useParams } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { findModule } from "@/lib/modules";

export default function ModulePage() {
  const { module } = useParams<{ module: string }>();
  const m = findModule(module);
  if (!m) notFound();

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex items-start gap-4">
        <span className="grid size-12 place-items-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
          <m.icon size={24} />
        </span>
        <div>
          <h1 className="text-2xl font-semibold">{m.name}</h1>
          <p className="text-sm text-zinc-500">{m.summary}</p>
        </div>
      </div>
      <div className="card">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-medium">Planned features</h2>
          <span className="badge">Coming in Phase {m.phase}</span>
        </div>
        <ul className="space-y-2">
          {m.features.map((f) => (
            <li key={f} className="flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
              <CheckCircle2 size={16} className="text-zinc-300 dark:text-zinc-600" /> {f}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
