/**
 * Signal Processing & Duplicate-Event Protection Module.
 *
 * Ensures that replayed WebSocket events, RPC polling overlaps, or restart
 * recovery sweeps never trigger duplicate paper/copy orders.
 */

export interface RawTraderEvent {
  source: "pumpfun" | "fomo" | "solana-rpc" | "demo";
  txSignature: string;
  walletAddress: string;
  tokenMint: string;
  side: "BUY" | "SELL";
  slot: number;
}

export function buildEventIdempotencyKey(event: RawTraderEvent): string {
  return [
    event.source,
    event.txSignature.trim(),
    event.walletAddress.trim(),
    event.tokenMint.trim(),
    event.side,
  ].join(":");
}

export class EventDeduplicator {
  private readonly seenKeys = new Set<string>();
  private lastProcessedSlot = 0;

  constructor(initialKeys: string[] = [], initialSlot = 0) {
    for (const key of initialKeys) {
      this.seenKeys.add(key);
    }
    this.lastProcessedSlot = initialSlot;
  }

  public shouldProcess(event: RawTraderEvent): boolean {
    const key = buildEventIdempotencyKey(event);
    if (this.seenKeys.has(key)) {
      return false;
    }
    this.seenKeys.add(key);
    if (event.slot > this.lastProcessedSlot) {
      this.lastProcessedSlot = event.slot;
    }
    return true;
  }

  public getCheckpoint(): { processedCount: number; lastProcessedSlot: number } {
    return {
      processedCount: this.seenKeys.size,
      lastProcessedSlot: this.lastProcessedSlot,
    };
  }
}
