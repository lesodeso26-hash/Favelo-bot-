-- =============================================================================
-- Favelo Bot — Phase 7: Intelligent Trader Selection & Copy Optimization
-- =============================================================================
-- Strictly additive migration creating owner-scoped tables for:
--   1. public.trader_scoring_configs      (configurable scoring weights & version)
--   2. public.trader_scoring_history      (explainable trader scores, coverage, confidence)
--   3. public.trader_copy_settings        (per-trader copy controls; copy_enabled DEFAULT FALSE)
--   4. public.allocation_recommendations  (suggested PAPER allocations vs actual)
--   5. public.performance_change_alerts   (deterioration, drawdown, liquidity & rejection warnings)
--   6. public.strategy_evaluation_runs    (chronological train/test validation runs)
--
-- Security & Safety Invariants:
--   - PAPER TRADING ONLY (execution_mode = 'PAPER')
--   - New traders default to copy_enabled = FALSE (explicit user activation required)
--   - Strict InitPlan-optimized RLS: (SELECT auth.uid()) = owner_id
--   - Least-privilege grants: REVOKE ALL FROM PUBLIC, anon
-- =============================================================================

-- 1. trader_scoring_configs
CREATE TABLE IF NOT EXISTS public.trader_scoring_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  version TEXT NOT NULL DEFAULT 'v1.0.0',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  weights JSONB NOT NULL,
  min_sample_size INTEGER NOT NULL DEFAULT 10 CHECK (min_sample_size >= 1),
  high_confidence_sample_size INTEGER NOT NULL DEFAULT 25 CHECK (high_confidence_sample_size >= min_sample_size),
  stale_after_hours INTEGER NOT NULL DEFAULT 72 CHECK (stale_after_hours >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trader_scoring_configs_owner_active
  ON public.trader_scoring_configs (owner_id, is_active, updated_at DESC);

-- 2. trader_scoring_history
CREATE TABLE IF NOT EXISTS public.trader_scoring_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  trader_id UUID NOT NULL REFERENCES public.tracked_traders(id) ON DELETE CASCADE,
  config_version TEXT NOT NULL DEFAULT 'v1.0.0',
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  overall_score NUMERIC(6,2) NOT NULL CHECK (overall_score >= 0 AND overall_score <= 100),
  ranking_category TEXT NOT NULL CHECK (
    ranking_category IN (
      'Top Performing',
      'Consistent',
      'High Risk',
      'Declining Performance',
      'Insufficient Data',
      'Temporarily Suspended'
    )
  ),
  confidence_level TEXT NOT NULL CHECK (confidence_level IN ('LOW', 'MEDIUM', 'HIGH')),
  confidence_score NUMERIC(6,2) NOT NULL CHECK (confidence_score >= 0 AND confidence_score <= 100),
  sample_size INTEGER NOT NULL DEFAULT 0 CHECK (sample_size >= 0),
  data_coverage_pct NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (data_coverage_pct >= 0 AND data_coverage_pct <= 100),
  metric_scores JSONB NOT NULL DEFAULT '{}'::jsonb,
  positive_factors JSONB NOT NULL DEFAULT '[]'::jsonb,
  negative_factors JSONB NOT NULL DEFAULT '[]'::jsonb,
  data_quality_warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  wallet_performance_summary JSONB,
  copy_performance_summary JSONB,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trader_scoring_history_owner_trader_time
  ON public.trader_scoring_history (owner_id, trader_id, computed_at DESC);

CREATE INDEX IF NOT EXISTS idx_trader_scoring_history_owner_time
  ON public.trader_scoring_history (owner_id, computed_at DESC);

-- 3. trader_copy_settings (explicit user activation required: copy_enabled DEFAULT FALSE)
CREATE TABLE IF NOT EXISTS public.trader_copy_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  trader_id UUID NOT NULL REFERENCES public.tracked_traders(id) ON DELETE CASCADE,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  copy_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  is_paused BOOLEAN NOT NULL DEFAULT FALSE,
  pause_reason TEXT,
  position_size_multiplier NUMERIC(6,3) NOT NULL DEFAULT 1.0 CHECK (position_size_multiplier > 0 AND position_size_multiplier <= 3.0),
  max_exposure_pct NUMERIC(6,2) NOT NULL DEFAULT 15.0 CHECK (max_exposure_pct > 0 AND max_exposure_pct <= 100),
  max_open_positions INTEGER NOT NULL DEFAULT 3 CHECK (max_open_positions >= 1 AND max_open_positions <= 50),
  max_slippage_bps INTEGER NOT NULL DEFAULT 250 CHECK (max_slippage_bps >= 10 AND max_slippage_bps <= 2000),
  min_liquidity_sol NUMERIC(14,4) NOT NULL DEFAULT 30.0 CHECK (min_liquidity_sol >= 0),
  individual_risk_limit_pct NUMERIC(6,2) NOT NULL DEFAULT 3.0 CHECK (individual_risk_limit_pct > 0 AND individual_risk_limit_pct <= 50),
  activated_by_user_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (owner_id, trader_id)
);

CREATE INDEX IF NOT EXISTS idx_trader_copy_settings_owner_enabled
  ON public.trader_copy_settings (owner_id, copy_enabled, is_paused);

-- 4. allocation_recommendations (suggested vs actual, never auto-mutates settings)
CREATE TABLE IF NOT EXISTS public.allocation_recommendations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  total_paper_capital_sol NUMERIC(18,6) NOT NULL CHECK (total_paper_capital_sol >= 0),
  total_suggested_sol NUMERIC(18,6) NOT NULL CHECK (total_suggested_sol >= 0),
  total_actual_sol NUMERIC(18,6) NOT NULL DEFAULT 0 CHECK (total_actual_sol >= 0),
  recommendations JSONB NOT NULL DEFAULT '[]'::jsonb,
  constraints_applied JSONB NOT NULL DEFAULT '[]'::jsonb,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_allocation_recommendations_owner_time
  ON public.allocation_recommendations (owner_id, generated_at DESC);

-- 5. performance_change_alerts
CREATE TABLE IF NOT EXISTS public.performance_change_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  trader_id UUID NOT NULL REFERENCES public.tracked_traders(id) ON DELETE CASCADE,
  alert_type TEXT NOT NULL CHECK (
    alert_type IN (
      'loss_streak_increase',
      'drawdown_spike',
      'declining_profitability',
      'excessive_frequency',
      'illiquid_token_exposure',
      'repeated_rejections',
      'stale_data',
      'ranking_changed'
    )
  ),
  severity TEXT NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
  title TEXT NOT NULL,
  explanation TEXT NOT NULL,
  metrics_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_performance_change_alerts_owner_time
  ON public.performance_change_alerts (owner_id, detected_at DESC);

CREATE INDEX IF NOT EXISTS idx_performance_change_alerts_owner_trader
  ON public.performance_change_alerts (owner_id, trader_id, detected_at DESC);

-- 6. strategy_evaluation_runs (chronological train/test validation)
CREATE TABLE IF NOT EXISTS public.strategy_evaluation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'PAPER' CHECK (execution_mode = 'PAPER'),
  config_version TEXT NOT NULL DEFAULT 'v1.0.0',
  train_sample_size INTEGER NOT NULL DEFAULT 0 CHECK (train_sample_size >= 0),
  test_sample_size INTEGER NOT NULL DEFAULT 0 CHECK (test_sample_size >= 0),
  data_coverage_pct NUMERIC(6,2) NOT NULL DEFAULT 0 CHECK (data_coverage_pct >= 0 AND data_coverage_pct <= 100),
  look_ahead_bias_free BOOLEAN NOT NULL DEFAULT TRUE,
  optimized_return_pct NUMERIC(10,4),
  baseline_return_pct NUMERIC(10,4),
  optimized_max_drawdown_pct NUMERIC(10,4),
  baseline_max_drawdown_pct NUMERIC(10,4),
  overfitting_risk TEXT NOT NULL CHECK (overfitting_risk IN ('LOW', 'MODERATE', 'HIGH', 'INSUFFICIENT_DATA')),
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  evaluated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_strategy_evaluation_runs_owner_time
  ON public.strategy_evaluation_runs (owner_id, evaluated_at DESC);

-- 7. Strict InitPlan-optimized RLS & Least-Privilege Grants
ALTER TABLE public.trader_scoring_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trader_scoring_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trader_copy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.allocation_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.performance_change_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strategy_evaluation_runs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.trader_scoring_configs FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.trader_scoring_history FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.trader_copy_settings FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.allocation_recommendations FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.performance_change_alerts FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.strategy_evaluation_runs FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE ON TABLE public.trader_scoring_configs TO authenticated;
GRANT SELECT, INSERT ON TABLE public.trader_scoring_history TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.trader_copy_settings TO authenticated;
GRANT SELECT, INSERT ON TABLE public.allocation_recommendations TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.performance_change_alerts TO authenticated;
GRANT SELECT, INSERT ON TABLE public.strategy_evaluation_runs TO authenticated;

DROP POLICY IF EXISTS trader_scoring_configs_owner_all ON public.trader_scoring_configs;
CREATE POLICY trader_scoring_configs_owner_all
  ON public.trader_scoring_configs FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS trader_scoring_history_owner_all ON public.trader_scoring_history;
CREATE POLICY trader_scoring_history_owner_all
  ON public.trader_scoring_history FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS trader_copy_settings_owner_all ON public.trader_copy_settings;
CREATE POLICY trader_copy_settings_owner_all
  ON public.trader_copy_settings FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS allocation_recommendations_owner_all ON public.allocation_recommendations;
CREATE POLICY allocation_recommendations_owner_all
  ON public.allocation_recommendations FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS performance_change_alerts_owner_all ON public.performance_change_alerts;
CREATE POLICY performance_change_alerts_owner_all
  ON public.performance_change_alerts FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);

DROP POLICY IF EXISTS strategy_evaluation_runs_owner_all ON public.strategy_evaluation_runs;
CREATE POLICY strategy_evaluation_runs_owner_all
  ON public.strategy_evaluation_runs FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = owner_id)
  WITH CHECK ((SELECT auth.uid()) = owner_id);
