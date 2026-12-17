import {
  Activity,
  BarChart3,
  Briefcase,
  Cpu,
  Crown,
  FileText,
  Home,
  Settings,
  ShieldCheck,
  Users,
  Wallet,
} from "lucide-react";
import type { NavSection } from "../types/domain";
import { SolanaMark } from "./BrandLogo";

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof Home }> = [
  { id: "dashboard", label: "Dashboard", icon: Home },
  { id: "traders", label: "Traders", icon: Users },
  { id: "wallets", label: "Wallets", icon: Wallet },
  { id: "signals", label: "Signals", icon: Activity },
  { id: "positions", label: "Positions", icon: Briefcase },
  { id: "risk", label: "Risk Management", icon: ShieldCheck },
  { id: "settings", label: "Settings", icon: Settings },
  { id: "logs", label: "Logs", icon: FileText },
  { id: "statistics", label: "Statistics", icon: BarChart3 },
  { id: "system", label: "System", icon: Cpu },
];

export function Sidebar({
  activeSection,
  onSelectSection,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const content = (
    <aside className="flex h-full w-56 flex-col justify-between border-r border-cyan-400/15 bg-[#071022]/95 px-3 py-4">
      <nav aria-label="Primary navigation" className="space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition ${
                isActive
                  ? "border border-cyan-400/35 bg-gradient-to-r from-cyan-500/25 via-teal-500/15 to-transparent text-white shadow-[0_0_20px_-6px_rgba(34,211,238,0.45)]"
                  : "border border-transparent text-slate-300/85 hover:bg-slate-800/45 hover:text-white"
              }`}
            >
              <Icon className={`h-4 w-4 ${isActive ? "text-cyan-300" : "text-slate-400"}`} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Bottom brand & Solana cards matching reference */}
      <div className="mt-6 space-y-3">
        <div className="favelo-card rounded-xl p-3">
          <div className="font-display text-xs font-bold tracking-wider text-cyan-300">
            FAVELO BOT
          </div>
          <div className="mt-0.5 text-[11px] text-slate-400">v0.3.0 · Phase 2</div>
          <div className="mt-2 flex items-center gap-1.5 text-[11px] text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span>Independent Project</span>
          </div>
          <div className="mt-1 text-[10px] font-medium text-amber-300/90">
            Paper Trading Only · €0 Tier
          </div>
        </div>

        <div className="favelo-card flex items-center justify-center gap-2.5 rounded-xl px-3 py-2.5">
          <SolanaMark className="h-6 w-6" />
          <div className="leading-tight">
            <div className="text-[10px] text-slate-400">Built on</div>
            <div className="font-display text-sm font-bold tracking-widest text-white">SOLANA</div>
          </div>
        </div>

        <div className="rounded-xl border border-cyan-400/10 bg-slate-900/40 px-3 py-3 text-center">
          <p className="text-[11px] italic leading-relaxed text-slate-300/85">
            “You don&apos;t have to find every edge yourself — copy the ones who already did.”
          </p>
          <Crown className="mx-auto mt-2 h-4 w-4 text-emerald-400" />
        </div>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <div className="hidden shrink-0 lg:block">{content}</div>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <div className="fixed inset-0 bg-black/70 backdrop-blur-xs" onClick={onCloseMobile} />
          <div className="relative z-50 h-full">{content}</div>
        </div>
      )}
    </>
  );
}
