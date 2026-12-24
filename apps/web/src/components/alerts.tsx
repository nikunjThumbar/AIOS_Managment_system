"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { api } from "@/lib/api";
import type { Alert } from "@/lib/types";

export function AlertList({ limit }: { limit?: number }) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  useEffect(() => {
    api<Alert[]>("/monitoring/alerts").then(setAlerts).catch(() => {});
  }, []);
  if (!alerts.length) return null;
  return (
    <div className="space-y-2" role="alert">
      {alerts.slice(0, limit).map((a) => (
        <Link key={a.id} href={a.kind === "budget" || a.kind === "forecast" ? "/cost" : "/monitoring"} className={`card flex items-start gap-3 !p-3 ${a.severity === "critical" ? "!border-red-300 dark:!border-red-900" : "!border-amber-300 dark:!border-amber-900"}`}>
          <AlertTriangle size={18} className={a.severity === "critical" ? "mt-0.5 text-red-600" : "mt-0.5 text-amber-600"} />
          <span className="text-sm"><span className="font-medium">{a.title}</span><span className="block text-xs text-zinc-500">{a.detail}</span></span>
        </Link>
      ))}
    </div>
  );
}
