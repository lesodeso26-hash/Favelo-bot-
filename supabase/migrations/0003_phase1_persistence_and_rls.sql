-- =============================================================================
-- Favelo Bot — Phase 1 Persistence Hardening, Indexes & Scoped RLS Policies
-- =============================================================================
-- Purpose:
-- 1. Enable authenticated browser users (via public anon key + user JWT) to
--    safely persist paper trading positions, paper orders, execution logs,
--    wallet balance snapshots, and tracked trader records WITHOUT ever using
--    the Supabase service_role key in the frontend.
-- 2. Add justified composite indexes for dashboard query patterns.
-- 3. Add automatic updated_at timestamp triggers.
-- 4. Keep PAPER TRADING ONLY enforced at the PostgreSQL layer.
-- =============================================================================

-- 1. Automatic updated_at trigger function
CREATE OR REPLACE FUNCTION public.set_updated_at_timestamp()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tracked_traders_updated_at ON public.tracked_traders;
CREATE TRIGGER trg_tracked_traders_updated_at
  BEFORE UPDATE ON public.tracked_traders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_timestamp();

DROP TRIGGER IF EXISTS trg_risk_settings_updated_at ON public.risk_settings;
CREATE TRIGGER trg_risk_settings_updated_at
  BEFORE UPDATE ON public.risk_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_timestamp();

DROP TRIGGER IF EXISTS trg_system_settings_updated_at ON public.system_settings;
CREATE TRIGGER trg_system_settings_updated_at
  BEFORE UPDATE ON public.system_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at_timestamp();

-- 2. Justified composite indexes for Phase 1 dashboard queries
CREATE INDEX IF NOT EXISTS idx_bot_orders_owner_created
  ON public.bot_orders (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trader_events_owner_observed
  ON public.trader_events (owner_id, observed_at DESC);

CREATE INDEX IF NOT EXISTS idx_trader_performance_owner_window
  ON public.trader_performance (owner_id, window_label, realized_pnl_pct DESC);

CREATE INDEX IF NOT EXISTS idx_bot_positions_owner_opened
  ON public.bot_positions (owner_id, status, opened_at DESC);

-- 3. Owner-scoped INSERT / UPDATE RLS policies for Paper Trading persistence
-- (All existing Phase 0 SELECT policies remain intact.)

DROP POLICY IF EXISTS "trader_performance_owner_write" ON public.trader_performance;
CREATE POLICY "trader_performance_owner_write" ON public.trader_performance
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "trader_performance_owner_update" ON public.trader_performance;
CREATE POLICY "trader_performance_owner_update" ON public.trader_performance
  FOR UPDATE TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "trader_events_owner_insert" ON public.trader_events;
CREATE POLICY "trader_events_owner_insert" ON public.trader_events
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "copy_signals_owner_insert" ON public.copy_signals;
CREATE POLICY "copy_signals_owner_insert" ON public.copy_signals
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "copy_signals_owner_update" ON public.copy_signals;
CREATE POLICY "copy_signals_owner_update" ON public.copy_signals
  FOR UPDATE TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

DROP POLICY IF EXISTS "bot_positions_owner_insert_paper" ON public.bot_positions;
CREATE POLICY "bot_positions_owner_insert_paper" ON public.bot_positions
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = owner_id
    AND execution_mode = 'PAPER'
  );

DROP POLICY IF EXISTS "bot_positions_owner_update_paper" ON public.bot_positions;
CREATE POLICY "bot_positions_owner_update_paper" ON public.bot_positions
  FOR UPDATE TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (
    auth.uid() = owner_id
    AND execution_mode = 'PAPER'
  );

DROP POLICY IF EXISTS "bot_orders_owner_insert_paper" ON public.bot_orders;
CREATE POLICY "bot_orders_owner_insert_paper" ON public.bot_orders
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = owner_id
    AND execution_mode = 'PAPER'
  );

DROP POLICY IF EXISTS "wallet_balances_owner_insert_paper" ON public.wallet_balances;
CREATE POLICY "wallet_balances_owner_insert_paper" ON public.wallet_balances
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = owner_id
    AND execution_mode = 'PAPER'
  );

DROP POLICY IF EXISTS "execution_logs_owner_insert" ON public.execution_logs;
CREATE POLICY "execution_logs_owner_insert" ON public.execution_logs
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = owner_id);
