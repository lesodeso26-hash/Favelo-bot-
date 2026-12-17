-- =============================================================================
-- Favelo Bot — Phase 0 Row Level Security (RLS) & Access Controls
-- =============================================================================
-- Ensures:
-- 1. Every table enforces RLS so users can only access their own records.
-- 2. The frontend uses ONLY the public anon key + user JWT (auth.uid()).
-- 3. Service-role credentials stay strictly on backend/worker environments
--    and are NEVER exposed to the browser.
-- =============================================================================

ALTER TABLE public.tracked_traders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trader_wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trader_performance ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trader_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.copy_signals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bot_positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bot_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.risk_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallet_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.execution_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;

-- Revoke broad public privileges before granting least-privilege authenticated access
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;

-- Owner-scoped policies for authenticated users
CREATE POLICY "tracked_traders_owner_all" ON public.tracked_traders
  FOR ALL TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE POLICY "trader_wallets_owner_all" ON public.trader_wallets
  FOR ALL TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE POLICY "trader_performance_owner_select" ON public.trader_performance
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY "trader_events_owner_select" ON public.trader_events
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY "copy_signals_owner_select" ON public.copy_signals
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY "bot_positions_owner_select_update" ON public.bot_positions
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY "bot_orders_owner_select" ON public.bot_orders
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY "risk_settings_owner_all" ON public.risk_settings
  FOR ALL TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (auth.uid() = owner_id);

CREATE POLICY "wallet_balances_owner_select" ON public.wallet_balances
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY "execution_logs_owner_select" ON public.execution_logs
  FOR SELECT TO authenticated
  USING (auth.uid() = owner_id);

CREATE POLICY "system_settings_owner_all" ON public.system_settings
  FOR ALL TO authenticated
  USING (auth.uid() = owner_id)
  WITH CHECK (
    auth.uid() = owner_id
    AND trading_mode = 'PAPER_ONLY'
    AND live_trading_enabled = FALSE
  );
