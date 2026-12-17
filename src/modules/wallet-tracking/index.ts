import { isValidSolanaPublicKey, rejectSensitiveWalletInput } from "../wallet-security";

/**
 * Wallet Tracking Module (Phase 0).
 *
 * Tracks public Solana wallet addresses only (read-only).
 * Rejects any seed phrase or private key input.
 */
export interface TrackedWalletValidation {
  valid: boolean;
  error?: string;
}

export function validateTrackedWalletAddress(address: string): TrackedWalletValidation {
  const securityCheck = rejectSensitiveWalletInput(address);
  if (!securityCheck.allowed) {
    return { valid: false, error: securityCheck.reason };
  }

  if (!isValidSolanaPublicKey(address)) {
    return {
      valid: false,
      error: "Please enter a valid public Solana wallet address (base58, 32–44 characters).",
    };
  }

  return { valid: true };
}
