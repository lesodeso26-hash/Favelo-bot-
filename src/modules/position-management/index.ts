import type { PaperPosition } from "../../types/domain";

/**
 * Position Management Module (Paper Mode).
 */
export function calculateUnrealizedPnlSol(positions: PaperPosition[]): number {
  return positions.reduce((sum, pos) => {
    const pnlSol = pos.sizeSol * (pos.pnlPct / 100);
    return sum + pnlSol;
  }, 0);
}

export function closePaperPosition(
  positions: PaperPosition[],
  positionId: string,
): { remaining: PaperPosition[]; closed: PaperPosition | null; realizedDeltaSol: number } {
  const target = positions.find((p) => p.id === positionId) ?? null;
  if (!target) {
    return { remaining: positions, closed: null, realizedDeltaSol: 0 };
  }
  const realizedDeltaSol = Number((target.sizeSol * (target.pnlPct / 100)).toFixed(4));
  const remaining = positions
    .filter((p) => p.id !== positionId)
    .map((p, index) => ({ ...p, rank: index + 1 }));
  return { remaining, closed: target, realizedDeltaSol };
}
