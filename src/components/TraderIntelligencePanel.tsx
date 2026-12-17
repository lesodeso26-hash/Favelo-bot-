import { useState } from "react";
import { CheckCircle2, Plus, ShieldAlert, Trash2, Users } from "lucide-react";
import { FOMO_PHASE2_ASSESSMENT } from "../modules/adapters/fomo";
import { PUMPFUN_FRONTEND_STATUS } from "../modules/adapters/pumpfun";
import { computeTraderPerformance, scoreTrader } from "../modules/trader-analytics";
import type {
  DiscoveredTraderProfile,
  DiscoveryDataSource,
  WalletVerificationStatus,
} from "../modules/trader-discovery";

interface TraderIntelligencePanelProps {
  traders: DiscoveredTraderProfile[];
  watchlistSummary: {
    count: number;
    minTarget: number;
    maxCapacity: number;
    verifiedWalletsCount: number;
    unverifiedWalletsCount: number;
    withinRecommendedRange: boolean;
  };
  onAddTrader: (input: {
    displayName: string;
    publicAddress: string;
    dataSource: DiscoveryDataSource;
    walletVerificationStatus: WalletVerificationStatus;
  }) => { ok: boolean; reason?: string };
  onRemoveTrader: (traderId: string) => void;
}

export function TraderIntelligencePanel({
  traders,
  watchlistSummary,
  onAddTrader,
  onRemoveTrader,
}: TraderIntelligencePanelProps) {
  const [displayName, setDisplayName] = useState("");
  const [publicAddress, setPublicAddress] = useState("");
  const [dataSource, setDataSource] = useState<DiscoveryDataSource>("manual");
  const [verificationStatus, setVerificationStatus] =
    useState<WalletVerificationStatus>("unverified");
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const res = onAddTrader({
      displayName,
      publicAddress,
      dataSource,
      walletVerificationStatus: verificationStatus,
    });
    if (res.ok) {
      setFeedback({ ok: true, text: `Added "${displayName.trim()}" to discovery watchlist.` });
      setDisplayName("");
      setPublicAddress("");
    } else {
      setFeedback({ ok: false, text: res.reason ?? "Could not add trader." });
    }
  };

  return (
    <div className="space-y-4">
      {/* Data-Source Availability Strip */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="favelo-card rounded-2xl p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">Pump.fun Developer API</span>
            <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              {PUMPFUN_FRONTEND_STATUS.availability.toUpperCase()}
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">{PUMPFUN_FRONTEND_STATUS.lastError}</p>
          <div className="mt-2 text-[10px] text-slate-500">
            Last sync: {PUMPFUN_FRONTEND_STATUS.lastSuccessfulSyncAt ?? "Never (server key not set)"}
          </div>
        </div>

        <div className="favelo-card rounded-2xl p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-white">FOMO Source Assessment</span>
            <span className="rounded bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-300">
              UNVERIFIED · DISABLED
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-slate-400">
            {FOMO_PHASE2_ASSESSMENT.recommendation}
          </p>
          <div className="mt-2 text-[10px] text-slate-500">
            Official API: {FOMO_PHASE2_ASSESSMENT.officialApiAvailable} · Cost: €0
          </div>
        </div>
      </div>

      {/* Watchlist Capacity & Add Trader Form */}
      <div className="favelo-card rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Users className="h-4 w-4 text-cyan-400" />
            <span>Trader Discovery Watchlist</span>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="rounded-md border border-cyan-400/25 bg-cyan-500/10 px-2 py-0.5 text-cyan-200 tabular-nums">
              {watchlistSummary.count} / {watchlistSummary.maxCapacity} traders (target{" "}
              {watchlistSummary.minTarget}–{watchlistSummary.maxCapacity})
            </span>
            <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-emerald-300 tabular-nums">
              {watchlistSummary.verifiedWalletsCount} Verified
            </span>
            <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-amber-300 tabular-nums">
              {watchlistSummary.unverifiedWalletsCount} Unverified
            </span>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-12">
          <input
            type="text"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Trader name / handle"
            className="rounded-xl border border-cyan-400/20 bg-slate-900/80 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400 md:col-span-3"
          />
          <input
            type="text"
            required
            value={publicAddress}
            onChange={(e) => setPublicAddress(e.target.value)}
            placeholder="Public Solana wallet address (no seed phrases)"
            className="rounded-xl border border-cyan-400/20 bg-slate-900/80 px-3 py-2 text-xs text-white outline-none focus:border-cyan-400 md:col-span-4"
          />
          <select
            value={dataSource}
            onChange={(e) => setDataSource(e.target.value as DiscoveryDataSource)}
            className="rounded-xl border border-cyan-400/20 bg-slate-900/80 px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400 md:col-span-2"
          >
            <option value="manual">Manual</option>
            <option value="pumpfun">Pump.fun</option>
            <option value="solana-rpc">Solana RPC</option>
          </select>
          <select
            value={verificationStatus}
            onChange={(e) => setVerificationStatus(e.target.value as WalletVerificationStatus)}
            className="rounded-xl border border-cyan-400/20 bg-slate-900/80 px-3 py-2 text-xs text-slate-200 outline-none focus:border-cyan-400 md:col-span-2"
          >
            <option value="unverified">Unverified Wallet</option>
            <option value="verified">Verified Wallet</option>
          </select>
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-cyan-500/25 px-3 py-2 text-xs font-semibold text-cyan-100 hover:bg-cyan-500/35 md:col-span-1"
          >
            <Plus className="h-3.5 w-3.5" />
            Add
          </button>
        </form>

        {feedback && (
          <div
            className={`mt-3 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
              feedback.ok
                ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                : "border-rose-400/30 bg-rose-500/10 text-rose-300"
            }`}
          >
            {feedback.ok ? (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            ) : (
              <ShieldAlert className="h-4 w-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Watchlist Table with Honest Unavailable Analytics & Explainable Score */}
        {traders.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-cyan-400/20 py-8 text-center text-xs text-slate-400">
            No real tracked traders added yet. Add a public Solana wallet above—Favelo Bot never
            invents trader identities or performance metrics.
          </div>
        ) : (
          <div className="mt-4 space-y-2.5">
            {traders.map((trader) => {
              const primaryWallet = trader.wallets[0];
              const isVerified = primaryWallet?.verificationStatus === "verified";
              // Honest analytics: without synced trade history, metrics are marked unavailable
              const metrics = computeTraderPerformance({
                closedTrades: [],
                dataCoveragePct: null,
                observationWindowDays: null,
                lastUpdatedAt: null,
              });
              const scored = scoreTrader(metrics, { walletVerified: isVerified });

              return (
                <div
                  key={trader.id}
                  className="rounded-xl border border-cyan-400/15 bg-slate-900/55 p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{trader.displayName}</span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {primaryWallet
                          ? `${primaryWallet.publicAddress.slice(0, 6)}...${primaryWallet.publicAddress.slice(-4)}`
                          : "No wallet"}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          isVerified
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        {isVerified ? "Verified Wallet" : "Unverified Wallet"}
                      </span>
                      <span className="rounded bg-cyan-500/10 px-1.5 py-0.5 text-[10px] text-cyan-300">
                        Source: {trader.dataSource}
                      </span>
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="rounded-md border border-amber-400/25 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200 tabular-nums">
                        Score: {scored.score}/100 ({scored.classification.replace("_", " ")})
                      </span>
                      <button
                        type="button"
                        onClick={() => onRemoveTrader(trader.id)}
                        aria-label={`Remove ${trader.displayName}`}
                        className="rounded-lg border border-rose-400/25 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-4">
                    <div>
                      <span className="text-slate-400">Realized PnL: </span>
                      <span className="text-slate-300">Unavailable</span>
                    </div>
                    <div>
                      <span className="text-slate-400">Unrealized PnL: </span>
                      <span className="text-slate-300">Unavailable</span>
                    </div>
                    <div>
                      <span className="text-slate-400">Analyzed Trades: </span>
                      <span className="text-slate-200 tabular-nums">
                        {metrics.totalAnalyzedTrades}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400">Data Coverage: </span>
                      <span className="text-slate-300">Unavailable</span>
                    </div>
                  </div>

                  <div className="mt-2 text-[10px] text-slate-400">
                    <strong className="text-slate-300">Score reasoning:</strong>{" "}
                    {scored.explanations.slice(0, 3).join(" ")}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
