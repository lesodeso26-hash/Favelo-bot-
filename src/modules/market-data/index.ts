/**
 * Replaceable Market Data Provider Interface (€0 Free-Tier Registry).
 */

export interface TokenPriceQuote {
  mint: string;
  priceUsd: number;
  priceSol: number;
  source: string;
  quotedAt: string;
}

export interface MarketDataProvider {
  readonly id: string;
  readonly name: string;
  readonly freeTierNotes: string;
  readonly monthlyCostEur: 0;
  getTokenQuote(mint: string): Promise<TokenPriceQuote | null>;
}

export const FREE_TIER_MARKET_PROVIDERS = [
  {
    id: "solana-public-rpc",
    name: "Solana Mainnet Public RPC",
    rateLimit: "Strict public rate limits (~100 req / 10s per IP)",
    monthlyCostEur: 0,
    phase0Status: "Standby (Phase 1+)",
  },
  {
    id: "dexscreener-public",
    name: "DexScreener Public API",
    rateLimit: "60–300 requests/min (no API key required)",
    monthlyCostEur: 0,
    phase0Status: "Standby (Phase 1+)",
  },
  {
    id: "jupiter-price-public",
    name: "Jupiter Public Price / Quote API",
    rateLimit: "Free public tier with rate limits",
    monthlyCostEur: 0,
    phase0Status: "Standby (Phase 1+)",
  },
] as const;
