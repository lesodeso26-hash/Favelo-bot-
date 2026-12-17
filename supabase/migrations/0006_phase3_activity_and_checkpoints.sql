-- =============================================================================
-- Favelo Bot — Migration 0006: Phase 3 Trader Activity Metadata & Sync Checkpoints
-- =============================================================================
-- Additive migration preserving all Phase 0–2 tables, RLS policies, and
-- PAPER TRADING ONLY constraints.
--
-- Pre-production audit hardening applied (Supabase Agent Skills & Postgres Best Practices):
--   1. Multi-wallet transaction uniqueness: (owner_id, trader_wallet_id, tx_signature)
--      with non-destructive pre-migration duplicate guard.
--   2. Foreign-key index on wallet_sync_checkpoints(trader_id) for fast JOINs & CASCADE.
--   3. InitPlan-optimized RLS policy using (SELECT auth.uid()) = owner_id.
--   4. Explicit REVOKE ALL FROM PUBLIC, anon on wallet_sync_checkpoints.
--   5. Wallet address length constraint CHECK (char_length(wallet_address) BETWEEN 32 AND 44).
-- =============================================================================

-- 1. Extend trader_events with Phase 3 classification, confidence, finality & metadata
ALTER TABLE public.trader_events
  ADD COLUMN IF NOT EXISTS classification TEXT NOT NULL DEFAULT 'UNKNOWN'
    CHECK (classification IN ('BUY', 'SELL', 'PARTIAL_SELL', 'UNKNOWN')),
  ADD COLUMN IF NOT EXISTS confidence NUMERIC(4, 3) NOT NULL DEFAULT 0.0
    CHECK (confidence BETWEEN 0 AND 1),
  ADD COLUMN IF NOT EXISTS finality TEXT NOT NULL DEFAULT 'finalized'
    CHECK (finality IN ('processed', 'confirmed', 'finalized')),
  ADD COLUMN IF NOT EXISTS partial_sell_pct NUMERIC(5, 2)
    CHECK (partial_sell_pct IS NULL OR (partial_sell_pct BETWEEN 0 AND 100)),
  ADD COLUMN IF NOT EXISTS discrepancies JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS provider_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Non-destructive pre-migration duplicate check for (owner_id, trader_wallet_id, tx_signature).
-- Never silently deletes existing rows; aborts cleanly with an actionable message if duplicates exist.
DO $$
DECLARE
  dup_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO dup_count
  FROM (
    SELECT owner_id, trader_wallet_id, tx_signature
    FROM public.trader_events
    GROUP BY owner_id, trader_wallet_id, tx_signature
    HAVING COUNT(*) > 1
  ) AS duplicates;

  IF dup_count > 0 THEN
    RAISE EXCEPTION
      'Migration 0006 aborted: found % duplicate (owner_id, trader_wallet_id, tx_signature) group(s) in public.trader_events. Inspect and resolve duplicates manually before re-running.',
      dup_count;
  END IF;
END
$$;

-- Replace any narrower owner+tx_signature index if present, and enforce multi-wallet-safe uniqueness
DROP INDEX IF EXISTS public.idx_trader_events_owner_tx_sig_unique;
CREATE UNIQUE INDEX IF NOT EXISTS idx_trader_events_owner_wallet_tx_sig_unique
  ON public.trader_events (owner_id, trader_wallet_id, tx_signature);

-- 2. Persistent wallet synchronization checkpoints for incremental polling & backfill
CREATE TABLE IF NOT EXISTS public.wallet_sync_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  trader_id UUID NOT NULL REFERENCES public.tracked_traders(id) ON DELETE CASCADE,
  wallet_address TEXT NOT NULL CHECK (char_length(wallet_address) BETWEEN 32 AND 44),
  last_signature TEXT,
  backfill_cursor TEXT,
  backfill_completed BOOLEAN NOT NULL DEFAULT FALSE,
  last_slot BIGINT CHECK (last_slot IS NULL OR last_slot >= 0),
  last_synced_at TIMESTAMPTZ,
  total_events_ingested INTEGER NOT NULL DEFAULT 0 CHECK (total_events_ingested >= 0),
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, wallet_address)
);

-- Foreign-key index (Postgres does not auto-index FK columns; speeds up JOINs & ON DELETE CASCADE)
CREATE INDEX IF NOT EXISTS idx_wallet_sync_checkpoints_trader_id
  ON public.wallet_sync_checkpoints (trader_id);

CREATE INDEX IF NOT EXISTS idx_wallet_sync_checkpoints_owner_synced
  ON public.wallet_sync_checkpoints (owner_id, last_synced_at DESC);

DROP TRIGGER IF EXISTS trg_wallet_sync_checkpoints_updated_at ON public.wallet_sync_checkpoints;
CREATE TRIGGER trg_wallet_sync_checkpoints_updated_at
  BEFORE UPDATE ON public.wallet_sync_checkpoints
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_timestamp();

-- 3. RLS & least-privilege grants (PUBLIC & anon revoked; authenticated owner-scoped)
ALTER TABLE public.wallet_sync_checkpoints ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.wallet_sync_checkpoints FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.wallet_sync_checkpoints TO authenticated;

DROP POLICY IF EXISTS "wallet_sync_checkpoints_owner_all" ON public.wallet_sync_checkpoints;
CREATE POLICY "wallet_sync_checkpoints_owner_all" ON public.wallet_sync_checkpoints
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);
