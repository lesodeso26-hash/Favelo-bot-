/**
 * Phase 6 — Operational Reliability, Circuit Breakers, Retries & Recovery Engine.
 *
 * Strictly zero-cost, free-tier respectful:
 * - Bounded exponential backoff (never aggressive polling loops)
 * - Per-provider circuit breakers (CLOSED -> OPEN -> HALF_OPEN -> CLOSED)
 * - Worker heartbeat tracking & missed-cycle detection
 * - Incident & automatic recovery lifecycle tracking
 * - Pauses new paper entries on critical provider outages without ever silently resuming STOP
 */

import type { UnifiedProviderStatus } from "../monitoring";

export type MonitoredComponent =
  | "solana-rpc"
  | "pumpfun"
  | "fomo"
  | "supabase"
  | "worker"
  | "copy-engine"
  | "risk-engine";

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export interface RetryBackoffOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  shouldRetry?: (err: unknown, attempt: number) => boolean;
  sleepFn?: (ms: number) => Promise<void>;
}

export interface RetryBackoffResult<T> {
  ok: boolean;
  data?: T;
  attempts: number;
  retriesUsed: number;
  totalDelayMs: number;
  error?: string;
}

/**
 * Executes an async operation with safe bounded exponential backoff.
 */
export async function retryWithExponentialBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryBackoffOptions = {},
): Promise<RetryBackoffResult<T>> {
  const maxRetries = Math.min(Math.max(0, options.maxRetries ?? 3), 5);
  const baseDelayMs = Math.max(10, options.baseDelayMs ?? 250);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 8_000);
  const sleepFn =
    options.sleepFn ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const shouldRetry = options.shouldRetry ?? (() => true);

  let totalDelayMs = 0;
  let lastError = "Operation failed.";

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const data = await operation(attempt);
      return {
        ok: true,
        data,
        attempts: attempt + 1,
        retriesUsed: attempt,
        totalDelayMs,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt < maxRetries && shouldRetry(err, attempt)) {
        const delayMs = Math.min(baseDelayMs * Math.pow(2, attempt), maxDelayMs);
        totalDelayMs += delayMs;
        await sleepFn(delayMs);
        continue;
      }
      return {
        ok: false,
        attempts: attempt + 1,
        retriesUsed: attempt,
        totalDelayMs,
        error: lastError,
      };
    }
  }

  return {
    ok: false,
    attempts: maxRetries + 1,
    retriesUsed: maxRetries,
    totalDelayMs,
    error: lastError,
  };
}

export interface CircuitBreakerConfig {
  failureThreshold?: number;
  cooldownMs?: number;
  nowFn?: () => number;
}

export interface CircuitBreakerSnapshot {
  state: CircuitBreakerState;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  openedAt: string | null;
  lastError: string | null;
}

/**
 * Per-provider circuit breaker preventing repeated failure storms on free-tier endpoints.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly nowFn: () => number;

  private state: CircuitBreakerState = "CLOSED";
  private consecutiveFailures = 0;
  private totalFailures = 0;
  private totalSuccesses = 0;
  private openedAtMs: number | null = null;
  private lastError: string | null = null;

  constructor(config: CircuitBreakerConfig = {}) {
    this.failureThreshold = Math.max(1, config.failureThreshold ?? 3);
    this.cooldownMs = Math.max(100, config.cooldownMs ?? 30_000);
    this.nowFn = config.nowFn ?? (() => Date.now());
  }

  public getState(): CircuitBreakerState {
    if (
      this.state === "OPEN" &&
      this.openedAtMs !== null &&
      this.nowFn() - this.openedAtMs >= this.cooldownMs
    ) {
      this.state = "HALF_OPEN";
    }
    return this.state;
  }

  public canExecute(): boolean {
    const current = this.getState();
    return current === "CLOSED" || current === "HALF_OPEN";
  }

  public recordSuccess(): { recoveredFromOpen: boolean } {
    const wasDegraded = this.state === "OPEN" || this.state === "HALF_OPEN";
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.totalSuccesses += 1;
    this.openedAtMs = null;
    this.lastError = null;
    return { recoveredFromOpen: wasDegraded };
  }

  public recordFailure(errorMessage: string): { trippedOpen: boolean; state: CircuitBreakerState } {
    this.consecutiveFailures += 1;
    this.totalFailures += 1;
    this.lastError = errorMessage;

    const alreadyOpen = this.state === "OPEN";
    if (this.state === "HALF_OPEN" || this.consecutiveFailures >= this.failureThreshold) {
      this.state = "OPEN";
      this.openedAtMs = this.nowFn();
      return { trippedOpen: !alreadyOpen, state: this.state };
    }

    return { trippedOpen: false, state: this.state };
  }

  public getSnapshot(): CircuitBreakerSnapshot {
    const state = this.getState();
    return {
      state,
      consecutiveFailures: this.consecutiveFailures,
      totalFailures: this.totalFailures,
      totalSuccesses: this.totalSuccesses,
      openedAt: this.openedAtMs ? new Date(this.openedAtMs).toISOString() : null,
      lastError: this.lastError,
    };
  }
}

export interface SystemIncidentRecord {
  id: string;
  component: MonitoredComponent;
  severity: "info" | "warn" | "critical";
  status: "open" | "recovered";
  title: string;
  detail: string;
  retryCount: number;
  circuitBreakerState: CircuitBreakerState | null;
  occurredAt: string;
  recoveredAt: string | null;
}

export interface ProviderHealthHistoryPoint {
  id: string;
  provider: "solana-rpc" | "pumpfun" | "fomo" | "supabase" | "worker";
  status: UnifiedProviderStatus;
  latencyMs: number | null;
  errorMessage: string | null;
  checkedAt: string;
}

export interface WorkerHeartbeatRecord {
  id: string;
  workerName: string;
  status: "ok" | "degraded" | "error";
  cycleDurationMs: number;
  expectedIntervalMs: number;
  missedCycles: number;
  walletsSynced: number;
  eventsIngested: number;
  lastError: string | null;
  recordedAt: string;
}

export interface ReliabilitySummarySnapshot {
  startedAt: string;
  uptimeSeconds: number;
  failedRequestsTotal: number;
  retriesTotal: number;
  openIncidentsCount: number;
  recoveredIncidentsCount: number;
  lastHeartbeatAt: string | null;
  lastSuccessfulCycleAt: string | null;
  missedCyclesDetected: number;
  shouldPauseNewEntries: boolean;
  pauseReason: string | null;
  circuitBreakers: Record<"solana-rpc" | "pumpfun" | "fomo" | "supabase", CircuitBreakerSnapshot>;
}

/**
 * Central Phase 6 Reliability & Recovery Coordinator.
 */
export class ReliabilityMonitor {
  private readonly nowFn: () => number;
  private readonly startedAtMs: number;
  private readonly breakers: Record<
    "solana-rpc" | "pumpfun" | "fomo" | "supabase",
    CircuitBreaker
  >;

  private failedRequestsTotal = 0;
  private retriesTotal = 0;
  private lastHeartbeatMs: number | null = null;
  private lastSuccessfulCycleMs: number | null = null;
  private expectedIntervalMs: number;
  private missedCyclesTotal = 0;
  private seq = 0;

  private readonly incidents: SystemIncidentRecord[] = [];
  private readonly healthHistory: ProviderHealthHistoryPoint[] = [];
  private readonly heartbeats: WorkerHeartbeatRecord[] = [];

  constructor(options: {
    failureThreshold?: number;
    cooldownMs?: number;
    expectedIntervalMs?: number;
    nowFn?: () => number;
  } = {}) {
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.startedAtMs = this.nowFn();
    this.expectedIntervalMs = Math.max(5_000, options.expectedIntervalMs ?? 60_000);
    const cbCfg = {
      failureThreshold: options.failureThreshold ?? 3,
      cooldownMs: options.cooldownMs ?? 30_000,
      nowFn: this.nowFn,
    };
    this.breakers = {
      "solana-rpc": new CircuitBreaker(cbCfg),
      pumpfun: new CircuitBreaker(cbCfg),
      fomo: new CircuitBreaker(cbCfg),
      supabase: new CircuitBreaker(cbCfg),
    };
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.nowFn()}_${this.seq}`;
  }

  public getCircuitBreaker(
    provider: "solana-rpc" | "pumpfun" | "fomo" | "supabase",
  ): CircuitBreaker {
    return this.breakers[provider];
  }

  public recordRetryCount(retries: number): void {
    if (retries > 0) this.retriesTotal += retries;
  }

  /**
   * Records a provider health probe result, updates its circuit breaker,
   * opens an incident on outage, or resolves open incidents on recovery.
   */
  public recordProviderProbe(input: {
    provider: "solana-rpc" | "pumpfun" | "fomo" | "supabase";
    status: UnifiedProviderStatus;
    latencyMs: number | null;
    errorMessage?: string | null;
    retriesUsed?: number;
  }): {
    historyPoint: ProviderHealthHistoryPoint;
    openedIncident: SystemIncidentRecord | null;
    recoveredIncidents: SystemIncidentRecord[];
  } {
    const nowIso = new Date(this.nowFn()).toISOString();
    if (input.retriesUsed && input.retriesUsed > 0) {
      this.retriesTotal += input.retriesUsed;
    }

    const historyPoint: ProviderHealthHistoryPoint = {
      id: this.nextId("ph"),
      provider: input.provider,
      status: input.status,
      latencyMs: input.latencyMs,
      errorMessage: input.errorMessage ?? null,
      checkedAt: nowIso,
    };
    this.healthHistory.unshift(historyPoint);
    if (this.healthHistory.length > 100) this.healthHistory.length = 100;

    const breaker = this.breakers[input.provider];
    let openedIncident: SystemIncidentRecord | null = null;
    let recoveredIncidents: SystemIncidentRecord[] = [];

    if (input.status === "CONNECTED") {
      breaker.recordSuccess();
      recoveredIncidents = this.resolveOpenIncidents(input.provider);
    } else if (input.status === "ERROR") {
      this.failedRequestsTotal += 1;
      const errText = input.errorMessage ?? `${input.provider} returned ERROR status.`;
      const trip = breaker.recordFailure(errText);
      const alreadyHasOpen = this.incidents.some(
        (i) => i.component === input.provider && i.status === "open",
      );
      if (!alreadyHasOpen || trip.trippedOpen) {
        openedIncident = this.createIncident({
          component: input.provider,
          severity:
            input.provider === "solana-rpc" || input.provider === "supabase"
              ? "critical"
              : "warn",
          title: trip.trippedOpen
            ? `${input.provider} circuit breaker OPEN`
            : `${input.provider} provider outage`,
          detail: errText,
          retryCount: input.retriesUsed ?? 0,
          circuitBreakerState: trip.state,
        });
      }
    }

    return { historyPoint, openedIncident, recoveredIncidents };
  }

  public createIncident(input: {
    component: MonitoredComponent;
    severity: "info" | "warn" | "critical";
    title: string;
    detail: string;
    retryCount?: number;
    circuitBreakerState?: CircuitBreakerState | null;
  }): SystemIncidentRecord {
    const rec: SystemIncidentRecord = {
      id: this.nextId("inc"),
      component: input.component,
      severity: input.severity,
      status: "open",
      title: input.title,
      detail: input.detail,
      retryCount: input.retryCount ?? 0,
      circuitBreakerState: input.circuitBreakerState ?? null,
      occurredAt: new Date(this.nowFn()).toISOString(),
      recoveredAt: null,
    };
    this.incidents.unshift(rec);
    if (this.incidents.length > 100) this.incidents.length = 100;
    return rec;
  }

  public resolveOpenIncidents(component: MonitoredComponent): SystemIncidentRecord[] {
    const nowIso = new Date(this.nowFn()).toISOString();
    const resolved: SystemIncidentRecord[] = [];
    for (const inc of this.incidents) {
      if (inc.component === component && inc.status === "open") {
        inc.status = "recovered";
        inc.recoveredAt = nowIso;
        resolved.push(inc);
      }
    }
    return resolved;
  }

  /**
   * Detects missed processing cycles since the last recorded heartbeat.
   */
  public detectMissedCycles(nowMs = this.nowFn()): number {
    if (this.lastHeartbeatMs === null) return 0;
    const elapsed = nowMs - this.lastHeartbeatMs;
    if (elapsed <= this.expectedIntervalMs * 1.5) return 0;
    return Math.max(1, Math.floor(elapsed / this.expectedIntervalMs) - 1);
  }

  /**
   * Records a worker processing cycle heartbeat and automatically detects missed cycles.
   */
  public recordHeartbeat(input: {
    workerName?: string;
    status: "ok" | "degraded" | "error";
    cycleDurationMs: number;
    walletsSynced: number;
    eventsIngested: number;
    lastError?: string | null;
  }): { heartbeat: WorkerHeartbeatRecord; missedCyclesIncident: SystemIncidentRecord | null } {
    const nowMs = this.nowFn();
    const missedCycles = this.detectMissedCycles(nowMs);
    if (missedCycles > 0) {
      this.missedCyclesTotal += missedCycles;
    }

    const hb: WorkerHeartbeatRecord = {
      id: this.nextId("hb"),
      workerName: input.workerName ?? "favelo-sync-worker",
      status: input.status,
      cycleDurationMs: Math.max(0, Math.round(input.cycleDurationMs)),
      expectedIntervalMs: this.expectedIntervalMs,
      missedCycles,
      walletsSynced: Math.max(0, Math.floor(input.walletsSynced)),
      eventsIngested: Math.max(0, Math.floor(input.eventsIngested)),
      lastError: input.lastError ?? null,
      recordedAt: new Date(nowMs).toISOString(),
    };

    this.lastHeartbeatMs = nowMs;
    if (input.status === "ok") {
      this.lastSuccessfulCycleMs = nowMs;
      this.resolveOpenIncidents("worker");
    }

    this.heartbeats.unshift(hb);
    if (this.heartbeats.length > 50) this.heartbeats.length = 50;

    let missedCyclesIncident: SystemIncidentRecord | null = null;
    if (missedCycles > 0) {
      missedCyclesIncident = this.createIncident({
        component: "worker",
        severity: "warn",
        title: `Detected ${missedCycles} missed sync cycle${missedCycles > 1 ? "s" : ""}`,
        detail: `Resumed from persisted checkpoints after hosting sleep or pause (${Math.round(
          (missedCycles + 1) * (this.expectedIntervalMs / 1000),
        )}s gap).`,
      });
    }

    return { heartbeat: hb, missedCyclesIncident };
  }

  public getIncidents(): SystemIncidentRecord[] {
    return [...this.incidents];
  }

  public getHealthHistory(): ProviderHealthHistoryPoint[] {
    return [...this.healthHistory];
  }

  public getHeartbeats(): WorkerHeartbeatRecord[] {
    return [...this.heartbeats];
  }

  public getSummary(): ReliabilitySummarySnapshot {
    const solCb = this.breakers["solana-rpc"].getSnapshot();
    const dbCb = this.breakers.supabase.getSnapshot();
    const shouldPause = solCb.state === "OPEN" || dbCb.state === "OPEN";
    const pauseReason =
      solCb.state === "OPEN"
        ? `Solana RPC circuit breaker OPEN (${solCb.lastError ?? "repeated failures"}).`
        : dbCb.state === "OPEN"
          ? `Supabase circuit breaker OPEN (${dbCb.lastError ?? "database outage"}).`
          : null;

    return {
      startedAt: new Date(this.startedAtMs).toISOString(),
      uptimeSeconds: Math.max(0, Math.floor((this.nowFn() - this.startedAtMs) / 1000)),
      failedRequestsTotal: this.failedRequestsTotal,
      retriesTotal: this.retriesTotal,
      openIncidentsCount: this.incidents.filter((i) => i.status === "open").length,
      recoveredIncidentsCount: this.incidents.filter((i) => i.status === "recovered").length,
      lastHeartbeatAt: this.lastHeartbeatMs ? new Date(this.lastHeartbeatMs).toISOString() : null,
      lastSuccessfulCycleAt: this.lastSuccessfulCycleMs
        ? new Date(this.lastSuccessfulCycleMs).toISOString()
        : null,
      missedCyclesDetected: this.missedCyclesTotal,
      shouldPauseNewEntries: shouldPause,
      pauseReason,
      circuitBreakers: {
        "solana-rpc": solCb,
        pumpfun: this.breakers.pumpfun.getSnapshot(),
        fomo: this.breakers.fomo.getSnapshot(),
        supabase: dbCb,
      },
    };
  }
}
