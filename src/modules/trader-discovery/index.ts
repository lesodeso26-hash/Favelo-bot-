import type { TraderRankItem } from "../../types/domain";
import type { PumpFunLeaderboardEntry } from "../adapters/pumpfun";
import { validateTrackedWalletAddress } from "../wallet-tracking";

/**
 * Trader Discovery Engine (Phase 2).
 *
 * Manages a watchlist of 20–50 Solana traders with:
 * - Duplicate trader and duplicate wallet prevention
 * - Public-address-only validation (rejects seed phrases & private keys)
 * - Explicit verified vs. unverified wallet association tracking
 * - Discovery timestamps & data source attribution
 * - Zero fabricated identities or statistics
 */

export type DiscoveryDataSource = "pumpfun" | "solana-rpc" | "manual" | "fomo";
export type WalletVerificationStatus = "verified" | "unverified";

export interface DiscoveredWallet {
  publicAddress: string;
  verificationStatus: WalletVerificationStatus;
  verificationSource: string | null;
  addedAt: string;
}

export interface DiscoveredTraderProfile {
  id: string;
  displayName: string;
  sourceHandle: string | null;
  dataSource: DiscoveryDataSource;
  discoveredAt: string;
  status: "active" | "paused";
  wallets: DiscoveredWallet[];
  notes: string | null;
}

export interface WatchlistConfig {
  minTargetTraders: number;
  maxWatchlistSize: number;
}

export const DEFAULT_WATCHLIST_CONFIG: WatchlistConfig = Object.freeze({
  minTargetTraders: 20,
  maxWatchlistSize: 50,
});

export interface DiscoveryMutationResult {
  ok: boolean;
  trader?: DiscoveredTraderProfile;
  reason?: string;
  code?: "DUPLICATE_TRADER" | "DUPLICATE_WALLET" | "INVALID_WALLET" | "WATCHLIST_FULL" | "NOT_FOUND" | "INVALID_NAME";
}

export interface TraderDiscoveryFilter {
  minWinratePct: number;
  minTradesCount: number;
  excludeSuspectedWashTraders: boolean;
}

export const DEFAULT_DISCOVERY_FILTER: TraderDiscoveryFilter = {
  minWinratePct: 55,
  minTradesCount: 20,
  excludeSuspectedWashTraders: true,
};

export function filterRankedTraders(
  traders: TraderRankItem[],
  minWinratePct: number,
): TraderRankItem[] {
  return traders.filter((trader) => trader.winratePct >= minWinratePct);
}

function normalizeHandle(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export class TraderDiscoveryEngine {
  private readonly config: WatchlistConfig;
  private traders: DiscoveredTraderProfile[];

  constructor(
    initialTraders: DiscoveredTraderProfile[] = [],
    config: WatchlistConfig = DEFAULT_WATCHLIST_CONFIG,
  ) {
    this.config = config;
    this.traders = [...initialTraders];
  }

  public listTraders(): DiscoveredTraderProfile[] {
    return this.traders.map((t) => ({ ...t, wallets: [...t.wallets] }));
  }

  public getWatchlistSummary(): {
    count: number;
    minTarget: number;
    maxCapacity: number;
    verifiedWalletsCount: number;
    unverifiedWalletsCount: number;
    withinRecommendedRange: boolean;
  } {
    let verifiedWalletsCount = 0;
    let unverifiedWalletsCount = 0;
    for (const trader of this.traders) {
      for (const wallet of trader.wallets) {
        if (wallet.verificationStatus === "verified") verifiedWalletsCount++;
        else unverifiedWalletsCount++;
      }
    }
    const count = this.traders.length;
    return {
      count,
      minTarget: this.config.minTargetTraders,
      maxCapacity: this.config.maxWatchlistSize,
      verifiedWalletsCount,
      unverifiedWalletsCount,
      withinRecommendedRange:
        count >= this.config.minTargetTraders && count <= this.config.maxWatchlistSize,
    };
  }

  public addTrader(input: {
    displayName: string;
    publicAddress: string;
    dataSource: DiscoveryDataSource;
    walletVerificationStatus: WalletVerificationStatus;
    verificationSource?: string | null;
    sourceHandle?: string | null;
    notes?: string | null;
    discoveredAt?: string;
  }): DiscoveryMutationResult {
    const cleanName = input.displayName.trim();
    if (cleanName.length < 2 || cleanName.length > 60) {
      return {
        ok: false,
        code: "INVALID_NAME",
        reason: "Trader display name must be between 2 and 60 characters.",
      };
    }

    if (this.traders.length >= this.config.maxWatchlistSize) {
      return {
        ok: false,
        code: "WATCHLIST_FULL",
        reason: `Watchlist limit reached (${this.config.maxWatchlistSize} traders max). Remove a trader before adding another.`,
      };
    }

    const walletCheck = validateTrackedWalletAddress(input.publicAddress);
    if (!walletCheck.valid) {
      return {
        ok: false,
        code: "INVALID_WALLET",
        reason: walletCheck.error ?? "Invalid public Solana wallet address.",
      };
    }

    const cleanAddress = input.publicAddress.trim();
    const normName = normalizeHandle(cleanName);

    if (this.traders.some((t) => normalizeHandle(t.displayName) === normName)) {
      return {
        ok: false,
        code: "DUPLICATE_TRADER",
        reason: `Trader "${cleanName}" is already in the watchlist.`,
      };
    }

    if (this.traders.some((t) => t.wallets.some((w) => w.publicAddress === cleanAddress))) {
      return {
        ok: false,
        code: "DUPLICATE_WALLET",
        reason: `Wallet address ${cleanAddress.slice(0, 6)}...${cleanAddress.slice(-4)} is already tracked.`,
      };
    }

    const now = input.discoveredAt ?? new Date().toISOString();
    const profile: DiscoveredTraderProfile = {
      id: `disc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      displayName: cleanName,
      sourceHandle: input.sourceHandle?.trim() || null,
      dataSource: input.dataSource,
      discoveredAt: now,
      status: "active",
      notes: input.notes?.trim() || null,
      wallets: [
        {
          publicAddress: cleanAddress,
          verificationStatus: input.walletVerificationStatus,
          verificationSource:
            input.walletVerificationStatus === "verified"
              ? (input.verificationSource ?? input.dataSource)
              : null,
          addedAt: now,
        },
      ],
    };

    this.traders.unshift(profile);
    return { ok: true, trader: profile };
  }

  public removeTrader(traderId: string): DiscoveryMutationResult {
    const existing = this.traders.find((t) => t.id === traderId);
    if (!existing) {
      return { ok: false, code: "NOT_FOUND", reason: "Trader not found in watchlist." };
    }
    this.traders = this.traders.filter((t) => t.id !== traderId);
    return { ok: true, trader: existing };
  }

  public setWalletVerification(
    traderId: string,
    publicAddress: string,
    status: WalletVerificationStatus,
    verificationSource: string | null = null,
  ): DiscoveryMutationResult {
    const trader = this.traders.find((t) => t.id === traderId);
    if (!trader) {
      return { ok: false, code: "NOT_FOUND", reason: "Trader not found." };
    }
    const wallet = trader.wallets.find((w) => w.publicAddress === publicAddress);
    if (!wallet) {
      return { ok: false, code: "NOT_FOUND", reason: "Wallet not found on trader." };
    }
    wallet.verificationStatus = status;
    wallet.verificationSource = status === "verified" ? verificationSource : null;
    return { ok: true, trader };
  }

  /**
   * Ingests validated Pump.fun leaderboard entries without inventing missing fields.
   * Entries without explicit verification are recorded as `unverified`.
   */
  public ingestPumpFunCandidates(entries: PumpFunLeaderboardEntry[]): {
    added: number;
    skippedDuplicates: number;
    rejected: number;
  } {
    let added = 0;
    let skippedDuplicates = 0;
    let rejected = 0;

    for (const entry of entries) {
      const displayName =
        entry.username?.trim() ||
        `Wallet ${entry.walletAddress.slice(0, 4)}...${entry.walletAddress.slice(-4)}`;
      const res = this.addTrader({
        displayName,
        publicAddress: entry.walletAddress,
        dataSource: "pumpfun",
        walletVerificationStatus: "unverified",
        sourceHandle: entry.username,
      });

      if (res.ok) {
        added++;
      } else if (res.code === "DUPLICATE_TRADER" || res.code === "DUPLICATE_WALLET") {
        skippedDuplicates++;
      } else {
        rejected++;
      }
    }

    return { added, skippedDuplicates, rejected };
  }
}
