# Favelo Bot — Phase 0: Project Foundation

**Favelo Bot** is an independent Solana meme-coin copy-trading application built with a strict **€0/month** budget and **PAPER TRADING ONLY** safety architecture in Phase 0.

> **Safety Notice (Phase 0):** Live trading is permanently disabled at the UI, application runtime, and PostgreSQL schema levels. All dashboard metrics shown in Phase 0 are clearly labeled **DEMO / PAPER** placeholder data until Phase 1 connects read-only Solana market providers.

---

## 1. Non-Negotiable Principles

- **Independent project**: Completely separate codebase, database schema, and configuration.
- **€0 monthly budget**: Only genuinely free-tier services and open-source tools are used.
- **Browser-first development**: Runs entirely in the browser/cloud workspace with no local installation required.
- **Paper trading only**: Live execution is locked OFF (`RUNTIME_CONFIG.liveTradingEnabled = false` + SQL `CHECK (live_trading_enabled = FALSE)`).
- **Zero frontend secrets**: Never requests or stores seed phrases, private keys, or Supabase `service_role` keys in the browser.

---

## 2. Project Architecture

All 15 required functional areas are isolated into independent, replaceable modules under `src/modules/`:

```text
src/
├── config/
│   └── runtime.ts                 # Phase 0 Paper-Only runtime lock & public env loader
├── types/
│   └── domain.ts                  # Shared TypeScript domain contracts
├── modules/
│   ├── dashboard/                 # Clearly labeled Phase 0 demo dataset
│   ├── trader-discovery/          # Candidate Solana trader ranking & filtering
│   ├── wallet-tracking/           # Read-only public Solana address validation
│   ├── market-data/               # Replaceable free-tier market data provider registry
│   ├── adapters/
│   │   ├── pumpfun/               # Independent Pump.fun adapter contract (Phase 0 stub)
│   │   └── fomo/                  # Independent FOMO adapter contract (Phase 0 stub)
│   ├── signal-processing/         # Idempotency keys & duplicate-event deduplicator + slot checkpoint
│   ├── token-risk/                # Mint/freeze authority, holder concentration & liquidity risk scorer
│   ├── copy-trading/              # Deduplicate -> Risk Check -> Paper Execution pipeline
│   ├── order-execution/           # Hard-locked Paper-Only executor + Emergency STOP guard
│   ├── position-management/       # Paper position lifecycle & P/L calculations
│   ├── risk-management/           # Per-trade, max size, stop-loss, daily loss, max positions & filters
│   ├── wallet-security/           # Active seed-phrase & private-key blocker for frontend inputs
│   ├── notifications/             # In-app notification channel + future free webhook interface
│   └── monitoring/                # Structured execution logger & system health registry
├── components/                    # Favelo Bot dark-navy & cyan dashboard UI
└── App.tsx
supabase/
└── migrations/
    ├── 0001_initial_schema.sql    # All 11 tables, constraints, indexes, idempotency keys
    └── 0002_rls_and_security.sql  # Row Level Security policies & least-privilege roles
tests/
└── phase0.test.ts                 # Unit tests for safety locks, deduplication, risk & paper P/L
```

---

## 3. Database Integration & Migrations (Supabase PostgreSQL)

Migrations in `supabase/migrations/` prepare and harden all 11 required tables:

1. `0001_initial_schema.sql`: Creates all 11 tables (`tracked_traders`, `trader_wallets`, `trader_performance`, `trader_events`, `copy_signals`, `bot_positions`, `bot_orders`, `risk_settings`, `wallet_balances`, `execution_logs`, `system_settings`) with `UNIQUE (idempotency_key)` duplicate protection, `last_processed_slot` recovery checkpoints, and SQL `CHECK` constraints locking execution to `PAPER` / `live_trading_enabled = FALSE`.
2. `0002_rls_and_security.sql`: Enables Row Level Security on all 11 tables, revokes `anon` table access, and adds owner-scoped `SELECT` / core policies.
3. `0003_phase1_persistence_and_rls.sql`: Adds composite dashboard indexes, automatic `updated_at` triggers, and owner-scoped `INSERT` / `UPDATE` RLS policies (`WITH CHECK (auth.uid() = owner_id AND execution_mode = 'PAPER')`) so browser persistence works safely with only the public `anon` key + authenticated user JWT.
4. `0004_phase2_trader_intelligence.sql`: Extends `tracked_traders` with discovery source metadata, `trader_wallets` with `verification_status` (`verified` vs. `unverified`), `trader_performance` with nullable realized/unrealized analytics columns, and creates RLS-protected `trader_scores` for explainable scoring results.

### Phase 2 Intelligence & Data Sources
- **Pump.fun Developer API (`src/modules/adapters/pumpfun/index.ts`)**: Server-side-only adapter (`PUMPFUN_API_KEY`, never `VITE_*`) with schema validation, HTTP 401/403/404/429 (`Retry-After`) & 5xx handling, and bounded exponential backoff.
- **FOMO Source Assessment (`docs/FOMO_SOURCE_ASSESSMENT.md`)**: Independently documented as `UNVERIFIED — NOT INTEGRATED` behind a replaceable `FomoAdapter` stub to preserve the €0 budget and data integrity.

### Connecting Supabase Free Tier (€0/month)
1. Create a free Supabase project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** in Supabase and run the three migration files in order:
   - `supabase/migrations/0001_initial_schema.sql`
   - `supabase/migrations/0002_rls_and_security.sql`
   - `supabase/migrations/0003_phase1_persistence_and_rls.sql`
3. Create a user under **Authentication → Users** (Email/Password).
4. Copy `.env.example` to `.env.local` and set only your public credentials:
   ```env
   VITE_SUPABASE_URL=https://YOUR_PROJECT_REF.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_PUBLIC_ANON_KEY
   ```
   *Security guard:* `src/modules/database/supabaseClient.ts` actively inspects `VITE_SUPABASE_ANON_KEY` and blocks any `service_role` or `sb_secret_` key from being used in the browser.
5. Open **System** in the Favelo Bot sidebar and sign in to enable RLS-scoped database persistence.

### Duplicate-Event Protection & Restart Recovery
- Every ingested trader swap builds a deterministic `idempotency_key` (`source:txSignature:walletAddress:tokenMint:side`).
- Both the in-memory `EventDeduplicator` and PostgreSQL `UNIQUE` constraints (`23505` handled idempotently in `FaveloDatabaseRepository`) prevent duplicate signals or orders on reconnects or restarts.
- `system_settings.last_processed_slot` stores the recovery checkpoint so a restarted worker resumes cleanly from the last confirmed Solana slot.

---

## 4. €0 Free-Tier Quotas, Rate Limits & Limitations

| Service | Free Tier (€0/mo) | Key Quotas / Rate Limits | Inactivity / Upgrade Risks |
| --- | --- | --- | --- |
| **Supabase Free Plan** | PostgreSQL + Auth + Realtime | 500 MB DB storage, 50,000 MAU, 5 GB egress/mo, 2 free projects max | **Pauses after 7 days of inactivity** (manual resume required). Exceeding storage/egress blocks requests until next cycle or paid upgrade. |
| **Solana Public Mainnet RPC** | Free public endpoint | Strict IP rate limits (~100 req / 10s, bursts throttled) | Not suitable for high-frequency polling; Phase 1 must use backoff, caching, and low-frequency subscriptions. |
| **DexScreener Public API** | Free public REST API | ~60–300 requests/min (no API key) | Rate-limited on bursts; no SLA guarantee. |
| **Jupiter Public Price API** | Free public tier | Public rate limits apply | Subject to fair-use throttling during Solana congestion. |
| **GitHub Free** | Source control & Actions | Unlimited public/private repos, 2,000 CI minutes/mo (private) | Keep secrets out of Git history. |
| **Static Hosting (Vercel Hobby / Cloudflare Pages / Freecode Publish)** | Free tier for personal projects | Bandwidth & build-minute caps per provider | Static frontend only; any always-on WebSocket listener requires a separate free-tier-compatible strategy in Phase 1+. |

*No paid RPCs (e.g., Helius/QuickNode paid plans), paid indexing APIs, or paid hosting tiers are introduced.*

---

## 5. Development & Verification Commands

```bash
# Install dependencies (Bun)
bun install

# Start browser preview dev server
vp dev --port 3000 --host 0.0.0.0

# Typecheck, lint, test, and production build
vp run typecheck
vp run lint
vp test run
vp run build
```

---

## 6. Phase 0 Status & Remaining Limitations

### Completed in Phase 0
- React + TypeScript + Vite+ + Tailwind CSS foundation
- Full Favelo Bot dashboard matching the reference layout in **Paper Trading Only** mode
- Interactive paper controls: Emergency **STOP** button, Risk Management sliders/toggles, simulated **Sell (Paper)** position close, live session audit logs, and Wallet Security seed-phrase blocker
- 15 modular architecture boundaries including replaceable Pump.fun and FOMO adapter stubs
- Supabase PostgreSQL migrations (`0001_initial_schema.sql`, `0002_rls_and_security.sql`)
- Automated unit tests covering safety locks, deduplication, risk evaluation, and paper P/L

### Remaining Limitations (Deferred to Phase 1+ After Review)
- **No connected GitHub repo in this cloud workspace yet**: Files live in this cloud workspace until synced/pushed to your GitHub repository.
- **No live Solana data ingestion yet**: Pump.fun, FOMO, and Solana RPC adapters are intentional Phase 0 stubs; dashboard numbers are clearly labeled temporary demo data.
- **No live backend worker yet**: Always-on WebSocket wallet monitoring is not started in Phase 0.
- **Live trading permanently disabled**: Will remain disabled until Paper Trading is thoroughly validated and explicitly approved in a future phase.
