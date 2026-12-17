# Project notes

freecode reads this file before every change. Add anything it should always remember about this project.

## Favelo Bot — Phase 0 Guardrails
- Product name: **Favelo Bot** (independent Solana meme-coin copy-trading app).
- Monthly budget: **€0** — never introduce paid services, subscriptions, or paid APIs.
- Trading mode: **PAPER TRADING ONLY** — live trading must remain disabled in UI, runtime (`src/config/runtime.ts`), and SQL migrations (`supabase/migrations/`).
- Security: Never request, accept, or store seed phrases, private keys, or Supabase `service_role` keys in the frontend.
- Do not fabricate real market data or trader performance; clearly label any Phase 0 demo data.
- Do not start Phase 1 or implement real trading until Phase 0 is reviewed and approved by the user.

## Supabase Runtime Config (Phase 1+)
- Public credentials come from Vite env vars first, then from the Worker endpoint `GET /api/supabase-config`.
- `worker/index.ts` normalizes paste artifacts (quotes, newlines, zero-width chars) and blocks `service_role` / `sb_secret_` keys before anything reaches the browser.
- `GET /api/health` reports `tradingMode: "PAPER_ONLY"`, `liveTradingEnabled: false`, `supabaseConfigured`, `securityBlocked`.
- Deploy target: Worker `favelo-bot` with static assets from `dist/` (see `wrangler.jsonc`). Secrets are never stored in project files.
