/** A tiny bar chart with no chart library: one bar per day, hover for the exact value. */
export function Bars({ data, color = "bg-indigo-500", format = (n: number) => String(n), label }: { data: { label: string; value: number }[]; color?: string; format?: (n: number) => string; label: string }) {
  const max = Math.max(...data.map((d) => d.value), 0);
  return (
    <div role="img" aria-label={label}>
      <div className="flex h-28 items-end gap-0.5">
        {data.map((d) => (
          <div key={d.label} className="flex h-full flex-1 items-end" title={`${d.label}: ${format(d.value)}`}>
            <div className={`w-full rounded-t ${color}`} style={{ height: `${max ? Math.max((d.value / max) * 100, d.value ? 3 : 0) : 0}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-zinc-400"><span>{data[0]?.label.slice(5)}</span><span>{data.at(-1)?.label.slice(5)}</span></div>
    </div>
  );
}
