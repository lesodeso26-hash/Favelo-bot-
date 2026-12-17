import type { ExecutionLogEntry, ServiceHealthItem } from "../../types/domain";
import type { DatabaseHealthReport } from "../database";

/**
 * Monitoring & Logging Module (Phase 1).
 */
export function createLogEntry(
  level: ExecutionLogEntry["level"],
  module: string,
  message: string,
): ExecutionLogEntry {
  const now = new Date();
  const timestamp = now.toISOString().slice(11, 19) + " UTC";
  return {
    id: `${now.getTime()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp,
    level,
    module,
    message,
  };
}

function mapDbHealthToServiceItem(dbHealth?: DatabaseHealthReport): ServiceHealthItem {
  if (!dbHealth || dbHealth.status === "unconfigured") {
    return {
      id: "supabase",
      name: "Database (Supabase)",
      status: "Standby",
      detail: "Not Configured",
      tone: "amber",
    };
  }

  switch (dbHealth.status) {
    case "connecting":
      return {
        id: "supabase",
        name: "Database (Supabase)",
        status: "Standby",
        detail: "Checking...",
        tone: "cyan",
      };
    case "connected":
      return {
        id: "supabase",
        name: "Database (Supabase)",
        status: "Connected",
        detail: dbHealth.latencyMs !== null ? `${dbHealth.latencyMs}ms · RLS` : "RLS Active",
        tone: "emerald",
      };
    case "unauthenticated":
      return {
        id: "supabase",
        name: "Database (Supabase)",
        status: "Standby",
        detail: "Sign-in Req.",
        tone: "cyan",
      };
    case "security_blocked":
      return {
        id: "supabase",
        name: "Database (Supabase)",
        status: "Halted",
        detail: "Key Blocked",
        tone: "rose",
      };
    case "outage":
      return {
        id: "supabase",
        name: "Database (Supabase)",
        status: "Halted",
        detail: "Outage",
        tone: "rose",
      };
  }
}

export type UnifiedProviderStatus = "CONNECTED" | "NOT_CONFIGURED" | "DISABLED" | "ERROR";

export interface Phase3ProviderTelemetry {
  pumpfunStatus: UnifiedProviderStatus;
  pumpfunRateLimitRemaining: number | null;
  pumpfunLastSyncAt: string | null;
  fomoStatus: UnifiedProviderStatus;
  fomoLastSyncAt: string | null;
  solanaRpcStatus: UnifiedProviderStatus;
  solanaRpcLatencyMs: number | null;
  solanaIsPublicDev: boolean;
  lastSuccessfulSyncAt: string | null;
  monitoredTradersCount: number;
  successfulSyncs: number;
  failedSyncs: number;
  avgDetectionDelayMs: number | null;
  enginePausedByOutage?: boolean;
}

function formatShortUtc(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return new Date(ms).toISOString().slice(11, 16) + "Z";
}

function mapPumpFunToServiceItem(telemetry?: Phase3ProviderTelemetry): ServiceHealthItem {
  if (!telemetry || telemetry.pumpfunStatus === "NOT_CONFIGURED") {
    return {
      id: "pumpfun",
      name: "Pump.fun Adapter",
      status: "Standby",
      detail: "NOT CONFIGURED",
      tone: "amber",
    };
  }
  switch (telemetry.pumpfunStatus) {
    case "CONNECTED": {
      const syncLabel = formatShortUtc(telemetry.pumpfunLastSyncAt);
      const rlLabel =
        telemetry.pumpfunRateLimitRemaining !== null
          ? `RL ${telemetry.pumpfunRateLimitRemaining}`
          : null;
      const suffix = [rlLabel, syncLabel].filter(Boolean).join(" · ");
      return {
        id: "pumpfun",
        name: "Pump.fun Adapter",
        status: "Connected",
        detail: suffix ? `CONNECTED · ${suffix}` : "CONNECTED",
        tone: "emerald",
      };
    }
    case "DISABLED":
      return {
        id: "pumpfun",
        name: "Pump.fun Adapter",
        status: "Standby",
        detail: "DISABLED",
        tone: "amber",
      };
    case "ERROR":
    default:
      return {
        id: "pumpfun",
        name: "Pump.fun Adapter",
        status: "Halted",
        detail: "ERROR",
        tone: "rose",
      };
  }
}

function mapFomoToServiceItem(telemetry?: Phase3ProviderTelemetry): ServiceHealthItem {
  if (!telemetry || telemetry.fomoStatus === "DISABLED") {
    return {
      id: "fomo",
      name: "FOMO Adapter",
      status: "Standby",
      detail: "DISABLED",
      tone: "amber",
    };
  }
  switch (telemetry.fomoStatus) {
    case "CONNECTED": {
      const syncLabel = formatShortUtc(telemetry.fomoLastSyncAt);
      return {
        id: "fomo",
        name: "FOMO Adapter",
        status: "Connected",
        detail: syncLabel ? `CONNECTED · ${syncLabel}` : "CONNECTED",
        tone: "emerald",
      };
    }
    case "NOT_CONFIGURED":
      return {
        id: "fomo",
        name: "FOMO Adapter",
        status: "Standby",
        detail: "NOT CONFIGURED",
        tone: "amber",
      };
    case "ERROR":
    default:
      return {
        id: "fomo",
        name: "FOMO Adapter",
        status: "Halted",
        detail: "ERROR",
        tone: "rose",
      };
  }
}

function mapSolanaRpcToServiceItem(telemetry?: Phase3ProviderTelemetry): ServiceHealthItem {
  if (!telemetry || telemetry.solanaRpcStatus === "NOT_CONFIGURED") {
    return {
      id: "solana-rpc",
      name: "Solana RPC",
      status: "Standby",
      detail: "NOT CONFIGURED",
      tone: "cyan",
    };
  }
  switch (telemetry.solanaRpcStatus) {
    case "CONNECTED":
      return {
        id: "solana-rpc",
        name: "Solana RPC",
        status: "Connected",
        detail:
          telemetry.solanaRpcLatencyMs !== null
            ? `CONNECTED · ${telemetry.solanaRpcLatencyMs}ms`
            : "CONNECTED",
        tone: "emerald",
      };
    case "DISABLED":
      return {
        id: "solana-rpc",
        name: "Solana RPC",
        status: "Standby",
        detail: "DISABLED",
        tone: "amber",
      };
    case "ERROR":
    default:
      return {
        id: "solana-rpc",
        name: "Solana RPC",
        status: "Halted",
        detail: "ERROR",
        tone: "rose",
      };
  }
}

export function buildSystemStatusList(
  emergencyStopped: boolean,
  dbHealth?: DatabaseHealthReport,
  providerTelemetry?: Phase3ProviderTelemetry,
): ServiceHealthItem[] {
  const lastSync = formatShortUtc(providerTelemetry?.lastSuccessfulSyncAt ?? null);
  const syncDetail = providerTelemetry
    ? lastSync
      ? `${providerTelemetry.monitoredTradersCount}W · ${lastSync}`
      : `${providerTelemetry.monitoredTradersCount}W · On-Demand`
    : "On-Demand";

  return [
    mapDbHealthToServiceItem(dbHealth),
    mapPumpFunToServiceItem(providerTelemetry),
    mapFomoToServiceItem(providerTelemetry),
    mapSolanaRpcToServiceItem(providerTelemetry),
    {
      id: "ws-listener",
      name: "Activity Sync",
      status: providerTelemetry && providerTelemetry.successfulSyncs > 0 ? "Active" : "Standby",
      detail: syncDetail,
      tone: providerTelemetry && providerTelemetry.successfulSyncs > 0 ? "emerald" : "cyan",
    },
    {
      id: "wallet-security",
      name: "Wallet Security",
      status: "Locked",
      detail: "No Keys",
      tone: "emerald",
    },
    {
      id: "trading-engine",
      name: "Paper Trading Engine",
      status: emergencyStopped
        ? "Halted"
        : providerTelemetry?.enginePausedByOutage
          ? "Standby"
          : "Active",
      detail: emergencyStopped
        ? "STOP Active"
        : providerTelemetry?.enginePausedByOutage
          ? "Paused (Outage)"
          : "Paper Only",
      tone: emergencyStopped
        ? "rose"
        : providerTelemetry?.enginePausedByOutage
          ? "amber"
          : "emerald",
    },
    {
      id: "risk-engine",
      name: "Risk Management",
      status: "Active",
      detail: "Enforced",
      tone: "emerald",
    },
    {
      id: "dashboard",
      name: "Frontend Dashboard",
      status: "Active",
      detail: "v0.9.0 · P8",
      tone: "emerald",
    },
  ];
}
