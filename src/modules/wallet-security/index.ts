/**
 * Wallet Security Module (Phase 0)
 *
 * Strictly enforces that seed phrases and raw private keys are NEVER requested,
 * accepted, stored, or logged in the browser frontend.
 */

const SEED_PHRASE_WORD_COUNTS = new Set([12, 15, 18, 21, 24]);
const BASE58_PRIVATE_KEY_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;

export interface SecurityCheckResult {
  allowed: boolean;
  reason?: string;
}

export function rejectSensitiveWalletInput(input: string): SecurityCheckResult {
  const trimmed = input.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);

  if (SEED_PHRASE_WORD_COUNTS.has(words.length) && words.every((w) => /^[a-z]+$/i.test(w))) {
    return {
      allowed: false,
      reason: "Seed phrases are strictly forbidden in the Favelo Bot frontend.",
    };
  }

  if (BASE58_PRIVATE_KEY_PATTERN.test(trimmed)) {
    return {
      allowed: false,
      reason: "Private keys must never be entered or stored in the browser.",
    };
  }

  return { allowed: true };
}

export function isValidSolanaPublicKey(address: string): boolean {
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address.trim());
}

export const WALLET_SECURITY_POLICY = Object.freeze({
  frontendSeedPhraseAllowed: false,
  frontendPrivateKeyAllowed: false,
  signingMode: "PAPER_SIMULATED_ONLY" as const,
});
