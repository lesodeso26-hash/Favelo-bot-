-- =============================================================================
-- Favelo Bot — Phase 5: Copy-Trading Engine (PAPER TRADING ONLY)
-- =============================================================================
-- Additive migration extending bot_positions, bot_orders, risk_settings, and
-- system_settings for realistic paper execution, partial exits, source trader/tx
-- lineage, DB-backed per-wallet copy-action idempotency, and strict RLS /
-- least-privilege grants.
--
-- Safety invariants enforced at PostgreSQL level:
--   - execution_mode = 'PAPER'
--   - is_simulated = TRUE
--   - trading_mode = 'PAPER_ONLY'
--   - live_trading_enabled = FALSE
--   - auto_trading_enabled = FALSE
-- =============================================================================

-- 1. Extend bot_positions with source trader/wallet/tx lineage & partial-exit tracking
ALTER TABLE public.bot_positions
  ADD COLUMN IF NOT EXISTS source_trader_id UUID REFERENCES public.tracked_traders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_trader_name TEXT,
  ADD COLUMN IF NOT EXISTS source_wallet_address TEXT,
  ADD COLUMN IF NOT EXISTS source_tx_signature TEXT,
  ADD COLUMN IF NOT EXISTS initial_size_sol NUMERIC(18, 9),
  ADD COLUMN IF NOT EXISTS token_quantity NUMERIC(28, 9) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS initial_token_quantity NUMERIC(28, 9) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fees_paid_sol NUMERIC(18, 9) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS avg_slippage_bps INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS partial_exit_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS exit_price_sol NUMERIC(20, 10),
  ADD COLUMN IF NOT EXISTS close_reason TEXT,
  ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE public.bot_positions
SET initial_size_sol = size_sol
WHERE initial_size_sol IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_positions_is_simulated_true'
  ) THEN
    ALTER TABLE public.bot_positions
      ADD CONSTRAINT chk_bot_positions_is_simulated_true CHECK (is_simulated = TRUE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_positions_non_negative_metrics'
  ) THEN
    ALTER TABLE public.bot_positions
      ADD CONSTRAINT chk_bot_positions_non_negative_metrics CHECK (
        token_quantity >= 0
        AND initial_token_quantity >= 0
        AND fees_paid_sol >= 0
        AND avg_slippage_bps >= 0
        AND partial_exit_count >= 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_positions_wallet_length'
  ) THEN
    ALTER TABLE public.bot_positions
      ADD CONSTRAINT chk_bot_positions_wallet_length CHECK (
        source_wallet_address IS NULL OR char_length(source_wallet_address) BETWEEN 32 AND 44
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_positions_close_reason'
  ) THEN
    ALTER TABLE public.bot_positions
      ADD CONSTRAINT chk_bot_positions_close_reason CHECK (
        close_reason IS NULL OR close_reason IN (
          'copied_sell',
          'copied_partial_sell',
          'manual_paper_exit',
          'emergency_paper_exit',
          'stop_loss',
          'take_profit'
        )
      );
  END IF;
END $$;

-- Foreign key & query indexes for bot_positions
CREATE INDEX IF NOT EXISTS idx_bot_positions_source_trader_id
  ON public.bot_positions (source_trader_id)
  WHERE source_trader_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bot_positions_owner_wallet_mint_open
  ON public.bot_positions (owner_id, source_wallet_address, token_mint)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_bot_positions_owner_closed_at
  ON public.bot_positions (owner_id, closed_at DESC)
  WHERE status = 'closed';

-- DB-backed duplicate-position guard: max one paper position per (owner, wallet, source_tx)
CREATE UNIQUE INDEX IF NOT EXISTS uq_bot_positions_owner_wallet_source_tx
  ON public.bot_positions (owner_id, source_wallet_address, source_tx_signature)
  WHERE source_wallet_address IS NOT NULL AND source_tx_signature IS NOT NULL;

-- 2. Extend bot_orders with simulated execution telemetry & per-wallet tx idempotency
ALTER TABLE public.bot_orders
  ADD COLUMN IF NOT EXISTS source_wallet_address TEXT,
  ADD COLUMN IF NOT EXISTS source_tx_signature TEXT,
  ADD COLUMN IF NOT EXISTS action_type TEXT NOT NULL DEFAULT 'BUY',
  ADD COLUMN IF NOT EXISTS token_quantity NUMERIC(28, 9) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reference_price_sol NUMERIC(20, 10),
  ADD COLUMN IF NOT EXISTS slippage_bps INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fee_sol NUMERIC(18, 9) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS realized_pnl_sol NUMERIC(18, 9) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_simulated BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_orders_is_simulated_true'
  ) THEN
    ALTER TABLE public.bot_orders
      ADD CONSTRAINT chk_bot_orders_is_simulated_true CHECK (is_simulated = TRUE);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_orders_action_type'
  ) THEN
    ALTER TABLE public.bot_orders
      ADD CONSTRAINT chk_bot_orders_action_type CHECK (
        action_type IN ('BUY', 'SELL', 'PARTIAL_SELL', 'EMERGENCY_EXIT')
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_orders_non_negative_metrics'
  ) THEN
    ALTER TABLE public.bot_orders
      ADD CONSTRAINT chk_bot_orders_non_negative_metrics CHECK (
        token_quantity >= 0 AND slippage_bps >= 0 AND fee_sol >= 0
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_bot_orders_wallet_length'
  ) THEN
    ALTER TABLE public.bot_orders
      ADD CONSTRAINT chk_bot_orders_wallet_length CHECK (
        source_wallet_address IS NULL OR char_length(source_wallet_address) BETWEEN 32 AND 44
      );
  END IF;
END $$;

-- FK & lookup indexes for bot_orders
CREATE INDEX IF NOT EXISTS idx_bot_orders_position_id
  ON public.bot_orders (position_id)
  WHERE position_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bot_orders_signal_id
  ON public.bot_orders (signal_id)
  WHERE signal_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bot_orders_owner_created_at
  ON public.bot_orders (owner_id, created_at DESC);

-- DB-backed idempotency: max one copy action per source transaction per monitored wallet
CREATE UNIQUE INDEX IF NOT EXISTS uq_bot_orders_owner_wallet_source_tx
  ON public.bot_orders (owner_id, source_wallet_address, source_tx_signature)
  WHERE source_wallet_address IS NOT NULL AND source_tx_signature IS NOT NULL;

-- 3. Extend risk_settings with Phase 5 exposure, liquidity, slippage, and outage-pause controls
ALTER TABLE public.risk_settings
  ADD COLUMN IF NOT EXISTS max_exposure_per_trader_pct NUMERIC(5, 2) NOT NULL DEFAULT 25.00,
  ADD COLUMN IF NOT EXISTS min_liquidity_sol NUMERIC(18, 4) NOT NULL DEFAULT 25.0000,
  ADD COLUMN IF NOT EXISTS max_slippage_bps INTEGER NOT NULL DEFAULT 300,
  ADD COLUMN IF NOT EXISTS pause_on_provider_outage BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS emergency_paper_exit_enabled BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_risk_settings_phase5_bounds'
  ) THEN
    ALTER TABLE public.risk_settings
      ADD CONSTRAINT chk_risk_settings_phase5_bounds CHECK (
        max_exposure_per_trader_pct > 0
        AND max_exposure_per_trader_pct <= 100
        AND min_liquidity_sol >= 0
        AND max_slippage_bps BETWEEN 10 AND 2500
      );
  END IF;
END $$;

-- 4. Extend system_settings with explicit auto_trading_enabled = FALSE lock & emergency exit flag
ALTER TABLE public.system_settings
  ADD COLUMN IF NOT EXISTS auto_trading_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS emergency_paper_exit_enabled BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_system_settings_auto_trading_disabled'
  ) THEN
    ALTER TABLE public.system_settings
      ADD CONSTRAINT chk_system_settings_auto_trading_disabled CHECK (auto_trading_enabled = FALSE);
  END IF;
END $$;

-- 5. Enforce strict RLS (InitPlan-optimized) and least-privilege grants
ALTER TABLE public.bot_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bot_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.risk_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.bot_positions FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.bot_orders FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.risk_settings FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.system_settings FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE ON TABLE public.bot_positions TO authenticated;
GRANT SELECT, INSERT ON TABLE public.bot_orders TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.risk_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.system_settings TO authenticated;

-- Re-verify InitPlan-optimized owner RLS policies on Phase 5 tables
DROP POLICY IF EXISTS bot_positions_owner_all ON public.bot_positions;
CREATE POLICY bot_positions_owner_all
  ON public.bot_positions
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS bot_orders_owner_all ON public.bot_orders;
CREATE POLICY bot_orders_owner_all
  ON public.bot_orders
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS risk_settings_owner_all ON public.risk_settings;
CREATE POLICY risk_settings_owner_all
  ON public.risk_settings
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS system_settings_owner_all ON public.system_settings;
CREATE POLICY system_settings_owner_all
  ON public.system_settings
  FOR ALL
  TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);
