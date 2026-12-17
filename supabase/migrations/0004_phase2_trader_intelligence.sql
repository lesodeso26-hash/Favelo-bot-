-- =============================================================================
-- Favelo Bot — Phase 2 Trader Discovery, Wallet Verification & Scoring Schema
-- =============================================================================
-- Preserves all Phase 0 & Phase 1 tables, PAPER_ONLY locks, and RLS scoping.
-- =============================================================================

-- 1. Extend tracked_traders with discovery metadata
ALTER TABLE public.tracked_traders
  ADD COLUMN IF NOT EXISTS discovery_source TEXT NOT NULL DEFAULT 'manual'
    CHECK (discovery_source IN ('pumpfun', 'solana-rpc', 'manual', 'fomo')),
  ADD COLUMN IF NOT EXISTS source_handle TEXT,
  ADD COLUMN IF NOT EXISTS discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS source_metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tracked_traders_owner_name_unique
  ON public.tracked_traders (owner_id, lower(display_name));

-- 2. Extend trader_wallets with verified vs. unverified association tracking
ALTER TABLE public.trader_wallets
  ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('verified', 'unverified')),
  ADD COLUMN IF NOT EXISTS verification_source TEXT,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

-- 3. Extend trader_performance with full Phase 2 analytics (nullable when unavailable)
ALTER TABLE public.trader_performance
  ADD COLUMN IF NOT EXISTS realized_pnl_sol NUMERIC(18, 6),
  ADD COLUMN IF NOT EXISTS unrealized_pnl_sol NUMERIC(18, 6),
  ADD COLUMN IF NOT EXISTS profit_factor NUMERIC(10, 4),
  ADD COLUMN IF NOT EXISTS avg_winning_trade_sol NUMERIC(18, 6),
  ADD COLUMN IF NOT EXISTS avg_losing_trade_sol NUMERIC(18, 6),
  ADD COLUMN IF NOT EXISTS max_drawdown_pct NUMERIC(6, 2),
  ADD COLUMN IF NOT EXISTS avg_holding_minutes NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS trades_per_day NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS data_coverage_pct NUMERIC(5, 2) CHECK (data_coverage_pct IS NULL OR (data_coverage_pct BETWEEN 0 AND 100));

-- 4. trader_scores (explainable scoring & ranking persistence)
CREATE TABLE IF NOT EXISTS public.trader_scores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trader_id UUID NOT NULL REFERENCES public.tracked_traders(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  classification TEXT NOT NULL
    CHECK (classification IN ('verified_strong', 'promising_watch', 'high_risk', 'insufficient_sample')),
  breakdown JSONB NOT NULL DEFAULT '{}'::jsonb,
  explanations JSONB NOT NULL DEFAULT '[]'::jsonb,
  scored_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (trader_id)
);

CREATE INDEX IF NOT EXISTS idx_trader_scores_owner_score
  ON public.trader_scores (owner_id, score DESC);

ALTER TABLE public.trader_scores ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trader_scores FROM anon;

DROP POLICY IF EXISTS "trader_scores_owner_all" ON public.trader_scores;
CREATE POLICY "trader_scores_owner_all" ON public.trader_scores
  FOR ALL TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);
