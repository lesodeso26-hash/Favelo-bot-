import { Zap } from "lucide-react";
import type { ActivityEvent } from "../types/domain";

interface LiveActivityCardProps {
  events: ActivityEvent[];
  emergencyStopped: boolean;
  dataSourceLabel?: "REAL DATA" | "DEMO DATA" | "NOT CONFIGURED" | "UNAVAILABLE";
}

export function LiveActivityCard({
  events,
  emergencyStopped,
  dataSourceLabel = "DEMO DATA",
}: LiveActivityCardProps) {
  const isReal = dataSourceLabel === "REAL DATA";
  return (
    <div className="favelo-card flex flex-col rounded-2xl p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Zap className="h-4 w-4 text-emerald-400" />
          <h2 className="text-sm font-semibold text-white">Live Activity</h2>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
            isReal
              ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
              : "border-amber-400/25 bg-amber-500/10 text-amber-300"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              emergencyStopped ? "bg-rose-400" : isReal ? "bg-emerald-400" : "bg-amber-300"
            }`}
          />
          {emergencyStopped ? `Paused · ${dataSourceLabel}` : dataSourceLabel}
        </span>
      </div>

      <ul className="mt-3 space-y-2.5">
        {events.map((ev) => (
          <li
            key={ev.id}
            className="flex items-center justify-between gap-2 rounded-xl border border-cyan-400/10 bg-slate-900/45 px-2.5 py-2 text-xs"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${ev.avatarBg} text-sm`}
              >
                {ev.avatarEmoji}
              </span>
              <div className="min-w-0 leading-tight">
                <div className="truncate font-semibold text-slate-100">{ev.traderName}</div>
                <div className="text-[10px] text-slate-400 tabular-nums">{ev.walletShort}</div>
              </div>
            </div>

            <span
              className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold tracking-wide ${
                ev.side === "BUY"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-rose-500/20 text-rose-300"
              }`}
            >
              {ev.side}
            </span>

            <div className="flex min-w-0 items-center gap-1 font-semibold text-slate-100">
              <span>{ev.tokenEmoji}</span>
              <span className="truncate text-[11px]">{ev.tokenSymbol}</span>
            </div>

            <div className="shrink-0 text-right leading-tight tabular-nums">
              <div
                className={`text-[11px] font-semibold ${
                  ev.side === "BUY" ? "text-slate-100" : "text-rose-300"
                }`}
              >
                {ev.amountLabel}
              </div>
              <div className="text-[10px] text-slate-400">{ev.timestamp}</div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
