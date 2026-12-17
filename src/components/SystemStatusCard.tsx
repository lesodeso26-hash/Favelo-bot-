import { CheckCircle2, Cpu, ShieldAlert } from "lucide-react";
import type { ServiceHealthItem } from "../types/domain";

interface SystemStatusCardProps {
  services: ServiceHealthItem[];
  emergencyStopped: boolean;
}

const TONE_CLASSES: Record<ServiceHealthItem["tone"], string> = {
  emerald: "text-emerald-400",
  cyan: "text-cyan-300",
  amber: "text-amber-300",
  rose: "text-rose-400",
};

export function SystemStatusCard({ services, emergencyStopped }: SystemStatusCardProps) {
  return (
    <div className="favelo-card flex flex-col justify-between rounded-2xl p-4">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Cpu className="h-4 w-4 text-cyan-400" />
            <h2 className="text-sm font-semibold text-white">System Status</h2>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
              emergencyStopped ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                emergencyStopped ? "bg-rose-400" : "bg-emerald-400"
              }`}
            />
            {emergencyStopped ? "Buys Halted" : "Paper Mode Ready"}
          </span>
        </div>

        <ul className="mt-3 space-y-2 text-xs">
          {services.map((svc) => (
            <li
              key={svc.id}
              className="flex items-center justify-between gap-2 border-b border-cyan-400/8 pb-1.5 last:border-b-0"
            >
              <div className="flex items-center gap-2 text-slate-200">
                {svc.tone === "rose" ? (
                  <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                ) : (
                  <CheckCircle2 className={`h-3.5 w-3.5 ${TONE_CLASSES[svc.tone]}`} />
                )}
                <span>{svc.name}</span>
              </div>
              <div className="flex items-center gap-2.5 tabular-nums">
                <span className={`font-semibold ${TONE_CLASSES[svc.tone]}`}>{svc.status}</span>
                <span className="w-18 text-right text-[10px] text-slate-400">{svc.detail}</span>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {/* Bottom runtime guard summary */}
      <div className="mt-3 flex items-center justify-between rounded-xl border border-cyan-400/15 bg-slate-900/60 px-3 py-2 text-[11px]">
        <span className="text-slate-400">
          Mode <strong className="text-cyan-300">PAPER</strong>
        </span>
        <span className="text-slate-400">
          Live <strong className="text-amber-300">LOCKED</strong>
        </span>
        <span className="text-slate-400">
          Budget <strong className="text-emerald-400">€0/mo</strong>
        </span>
      </div>
    </div>
  );
}
