-- =============================================================================
-- Favelo Bot — Phase 0 Initial Database Schema (Supabase PostgreSQL)
-- =============================================================================
-- Security & Reliability Principles:
-- 1. PAPER TRADING ONLY in Phase 0 (enforced by CHECK constraints).
-- 2. Never stores seed phrases or private keys.
-- 3. Deterministic idempotency_key UNIQUE constraints prevent duplicate event
--    processing across WebSocket reconnects, RPC polling overlaps, and restarts.
-- 4. Restart recovery checkpoints stored in system_settings (last_processed_slot).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. tracked_traders
CREATE TABLE IF NOT EXISTS public.tracked_traders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
  notes TEXT,
  is_demo BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tracked_traders_owner_status
  ON public.tracked_traders (owner_id, status);

-- 2. trader_wallets (public Solana addresses ONLY — never private keys)
CREATE TABLE IF NOT EXISTS public.trader_wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trader_id UUID NOT NULL REFERENCES public.tracked_traders(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL,
  public_address TEXT NOT NULL CHECK (char_length(public_address) BETWEEN 32 AND 44),
  chain TEXT NOT NULL DEFAULT 'solana' CHECK (chain = 'solana'),
  label TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_slot BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, public_address)
);

CREATE INDEX IF NOT EXISTS idx_trader_wallets_public_address
  ON public.trader_wallets (public_address);

-- 3. trader_performance
CREATE TABLE IF NOT EXISTS public.trader_performance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trader_id UUID NOT NULL REFERENCES public.tracked_traders(id) ON DELETE CASCADE,
  owner_id UUID NOT NULL,
  window_label TEXT NOT NULL CHECK (window_label IN ('24h', '7d', '30d', 'all')),
  realized_pnl_pct NUMERIC(10, 4) NOT NULL DEFAULT 0,
  winrate_pct NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (winrate_pct BETWEEN 0 AND 100),
  total_trades INTEGER NOT NULL DEFAULT 0 CHECK (total_trades >= 0),
  volume_sol NUMERIC(18, 6) NOT NULL DEFAULT 0,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (trader_id, window_label)
);

-- 4. trader_events (duplicate-event protected via idempotency_key)
CREATE TABLE IF NOT EXISTS public.trader_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  trader_wallet_id UUID NOT NULL REFERENCES public.trader_wallets(id) ON DELETE CASCADE,
  source_adapter TEXT NOT NULL CHECK (source_adapter IN ('pumpfun', 'fomo', 'solana-rpc', 'demo')),
  idempotency_key TEXT NOT NULL UNIQUE,
  tx_signature TEXT NOT NULL,
  slot BIGINT NOT NULL CHECK (slot >= 0),
  token_mint TEXT NOT NULL,
  token_symbol TEXT,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  amount_sol NUMERIC(18, 9) NOT NULL CHECK (amount_sol >= 0),
  token_amount NUMERIC(28, 9),
  observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trader_events_slot
  ON public.trader_events (slot DESC);

-- 5. copy_signals (deduplicated normalized signals)
CREATE TABLE IF NOT EXISTS public.copy_signals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  trader_event_id UUID NOT NULL REFERENCES public.trader_events(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  token_mint TEXT NOT NULL,
  token_symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  risk_level TEXT NOT NULL CHECK (risk_level IN ('Low', 'Medium', 'High')),
  risk_score INTEGER NOT NULL DEFAULT 0 CHECK (risk_score BETWEEN 0 AND 100),
  decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'approved', 'rejected', 'executed_paper')),
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_copy_signals_owner_decision
  ON public.copy_signals (owner_id, decision, created_at DESC);

-- 6. bot_positions (Phase 0 locked to PAPER execution_mode)
CREATE TABLE IF NOT EXISTS public.bot_positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  signal_id UUID REFERENCES public.copy_signals(id) ON DELETE SET NULL,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  token_mint TEXT NOT NULL,
  token_symbol TEXT NOT NULL,
  token_name TEXT NOT NULL,
  entry_price_sol NUMERIC(20, 10) NOT NULL CHECK (entry_price_sol > 0),
  current_price_sol NUMERIC(20, 10) NOT NULL CHECK (current_price_sol > 0),
  size_sol NUMERIC(18, 9) NOT NULL CHECK (size_sol > 0),
  realized_pnl_sol NUMERIC(18, 9) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_bot_positions_owner_status
  ON public.bot_positions (owner_id, status);

-- 7. bot_orders (Phase 0 locked to PAPER execution_mode + idempotency_key)
CREATE TABLE IF NOT EXISTS public.bot_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  position_id UUID REFERENCES public.bot_positions(id) ON DELETE SET NULL,
  signal_id UUID REFERENCES public.copy_signals(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  token_mint TEXT NOT NULL,
  token_symbol TEXT NOT NULL,
  requested_sol NUMERIC(18, 9) NOT NULL CHECK (requested_sol > 0),
  executed_price_sol NUMERIC(20, 10),
  status TEXT NOT NULL DEFAULT 'simulated_filled'
    CHECK (status IN ('simulated_filled', 'rejected', 'halted_by_stop')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. risk_settings
CREATE TABLE IF NOT EXISTS public.risk_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL UNIQUE,
  risk_per_trade_pct NUMERIC(5, 2) NOT NULL DEFAULT 5.00 CHECK (risk_per_trade_pct > 0 AND risk_per_trade_pct <= 25),
  max_position_size_pct NUMERIC(5, 2) NOT NULL DEFAULT 10.00 CHECK (max_position_size_pct > 0 AND max_position_size_pct <= 50),
  stop_loss_pct NUMERIC(6, 2) NOT NULL DEFAULT -10.00 CHECK (stop_loss_pct < 0 AND stop_loss_pct >= -90),
  take_profit_pct NUMERIC(6, 2) NOT NULL DEFAULT 25.00 CHECK (take_profit_pct > 0),
  daily_loss_limit_pct NUMERIC(6, 2) NOT NULL DEFAULT -20.00 CHECK (daily_loss_limit_pct < 0 AND daily_loss_limit_pct >= -90),
  max_open_positions INTEGER NOT NULL DEFAULT 8 CHECK (max_open_positions BETWEEN 1 AND 50),
  risk_mode TEXT NOT NULL DEFAULT 'Normal' CHECK (risk_mode IN ('Conservative', 'Normal', 'Aggressive')),
  verified_tokens_only BOOLEAN NOT NULL DEFAULT TRUE,
  anti_scam_filter BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. wallet_balances (paper/simulated snapshots only)
CREATE TABLE IF NOT EXISTS public.wallet_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  total_sol NUMERIC(18, 9) NOT NULL CHECK (total_sol >= 0),
  available_sol NUMERIC(18, 9) NOT NULL CHECK (available_sol >= 0),
  realized_pnl_sol NUMERIC(18, 9) NOT NULL DEFAULT 0,
  unrealized_pnl_sol NUMERIC(18, 9) NOT NULL DEFAULT 0,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_balances_owner_time
  ON public.wallet_balances (owner_id, recorded_at DESC);

-- 10. execution_logs
CREATE TABLE IF NOT EXISTS public.execution_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('INFO', 'WARN', 'ERROR', 'GUARD')),
  module_name TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_execution_logs_owner_time
  ON public.execution_logs (owner_id, created_at DESC);

-- 11. system_settings (restart recovery checkpoints + Phase 0 live-trading lock)
CREATE TABLE IF NOT EXISTS public.system_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL UNIQUE,
  trading_mode TEXT NOT NULL DEFAULT 'PAPER_ONLY' CHECK (trading_mode = 'PAPER_ONLY'),
  live_trading_enabled BOOLEAN NOT NULL DEFAULT FALSE CHECK (live_trading_enabled = FALSE),
  emergency_stop_active BOOLEAN NOT NULL DEFAULT FALSE,
  last_processed_slot BIGINT NOT NULL DEFAULT 0 CHECK (last_processed_slot >= 0),
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
