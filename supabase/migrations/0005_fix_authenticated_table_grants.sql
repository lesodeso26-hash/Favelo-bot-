-- =============================================================================
-- Favelo Bot — Migration 0005: Least-Privilege Table Grants for `authenticated`
-- =============================================================================
-- Purpose:
--   Migrations 0001–0004 enabled RLS and defined owner-scoped policies for the
--   `authenticated` role, and revoked privileges from `anon`, but omitted
--   explicit PostgreSQL table-level GRANT statements for `authenticated`.
--   In PostgreSQL, table privileges are checked BEFORE RLS policies, causing
--   `42501: permission denied for table system_settings` even for signed-in
--   users with valid JWTs.
--
-- Security guarantees preserved:
--   - `anon` remains fully revoked on all public tables (no unauthenticated access).
--   - RLS remains ENABLED on all 12 tables with `auth.uid() = owner_id`.
--   - PAPER TRADING ONLY constraints (`PAPER_ONLY`, `live_trading_enabled = FALSE`,
--     `execution_mode = 'PAPER'`) remain enforced by CHECK constraints & RLS.
--   - No SECURITY DEFINER functions, no TRUNCATE/TRIGGER/REFERENCES grants.
--   - Only the exact operations required by FaveloDatabaseRepository are granted.
-- =============================================================================

-- 1. Ensure schema usage for authenticated role; keep anon revoked on all tables
GRANT USAGE ON SCHEMA public TO authenticated;

REVOKE ALL ON TABLE
  public.tracked_traders,
  public.trader_wallets,
  public.trader_performance,
  public.trader_events,
  public.copy_signals,
  public.bot_positions,
  public.bot_orders,
  public.risk_settings,
  public.wallet_balances,
  public.execution_logs,
  public.system_settings,
  public.trader_scores
FROM anon;

-- 2. Grant minimum required privileges per table to `authenticated`
--    (Every operation below is further constrained by owner-scoped RLS policies.)

-- Watchlist & wallet management (select, insert, update, delete)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tracked_traders TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.trader_wallets TO authenticated;

-- Analytics, signals & scoring (select + insert/upsert; no delete)
GRANT SELECT, INSERT, UPDATE ON TABLE public.trader_performance TO authenticated;
GRANT SELECT, INSERT ON TABLE public.trader_events TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.copy_signals TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.trader_scores TO authenticated;

-- Paper trading positions & orders (select + insert; update only on positions)
GRANT SELECT, INSERT, UPDATE ON TABLE public.bot_positions TO authenticated;
GRANT SELECT, INSERT ON TABLE public.bot_orders TO authenticated;

-- Paper wallet snapshots & append-only execution logs (select + insert only)
GRANT SELECT, INSERT ON TABLE public.wallet_balances TO authenticated;
GRANT SELECT, INSERT ON TABLE public.execution_logs TO authenticated;

-- Risk & system settings (select + upsert; no delete)
GRANT SELECT, INSERT, UPDATE ON TABLE public.risk_settings TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.system_settings TO authenticated;
