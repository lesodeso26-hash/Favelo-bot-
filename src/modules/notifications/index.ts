/**
 * Phase 6 — Zero-Cost Internal Notification & Alert System.
 *
 * Strictly €0/month: zero paid SMS, email, Telegram, or webhook services.
 * All alerts are stored internally in memory and persisted to `public.bot_notifications`
 * when authenticated with Supabase.
 *
 * Supported categories:
 * - provider_outage
 * - sync_failed
 * - db_error
 * - risk_limit
 * - paper_entry
 * - paper_exit
 * - system_recovery
 * - stop_activated
 */

export type NotificationCategory =
  | "provider_outage"
  | "sync_failed"
  | "db_error"
  | "risk_limit"
  | "paper_entry"
  | "paper_exit"
  | "system_recovery"
  | "stop_activated";

export type NotificationSeverity = "info" | "warn" | "critical";

export interface BotNotificationItem {
  id: string;
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string;
  isRead: boolean;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface NotifyInput {
  category: NotificationCategory;
  severity: NotificationSeverity;
  title: string;
  message: string;
  dedupeKey?: string;
  cooldownMs?: number;
  metadata?: Record<string, unknown>;
}

/**
 * In-app notification center with optional cooldown deduplication so repeated
 * provider failures don't flood the operator feed.
 */
export class NotificationCenter {
  private readonly maxItems: number;
  private readonly nowFn: () => number;
  private readonly items: BotNotificationItem[] = [];
  private readonly lastEmittedByKey = new Map<string, number>();
  private seq = 0;

  constructor(options: { maxItems?: number; nowFn?: () => number } = {}) {
    this.maxItems = Math.max(20, options.maxItems ?? 120);
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  public notify(input: NotifyInput): BotNotificationItem | null {
    const nowMs = this.nowFn();
    const dedupeKey = input.dedupeKey ?? `${input.category}:${input.title}`;
    const cooldownMs = input.cooldownMs ?? 0;

    if (cooldownMs > 0) {
      const prev = this.lastEmittedByKey.get(dedupeKey);
      if (prev !== undefined && nowMs - prev < cooldownMs) {
        return null;
      }
    }

    this.lastEmittedByKey.set(dedupeKey, nowMs);
    this.seq += 1;
    const item: BotNotificationItem = {
      id: `ntf_${nowMs}_${this.seq}`,
      category: input.category,
      severity: input.severity,
      title: input.title,
      message: input.message,
      isRead: false,
      metadata: input.metadata ?? {},
      createdAt: new Date(nowMs).toISOString(),
    };

    this.items.unshift(item);
    if (this.items.length > this.maxItems) {
      this.items.length = this.maxItems;
    }
    return item;
  }

  public hydrate(records: BotNotificationItem[]): void {
    const existingIds = new Set(this.items.map((i) => i.id));
    for (const rec of records) {
      if (!existingIds.has(rec.id)) {
        this.items.push(rec);
        existingIds.add(rec.id);
      }
    }
    this.items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (this.items.length > this.maxItems) {
      this.items.length = this.maxItems;
    }
  }

  public markRead(id: string): boolean {
    const item = this.items.find((i) => i.id === id);
    if (!item) return false;
    item.isRead = true;
    return true;
  }

  public markAllRead(): number {
    let changed = 0;
    for (const item of this.items) {
      if (!item.isRead) {
        item.isRead = true;
        changed += 1;
      }
    }
    return changed;
  }

  public getAll(filter?: {
    category?: NotificationCategory;
    unreadOnly?: boolean;
  }): BotNotificationItem[] {
    return this.items.filter((item) => {
      if (filter?.category && item.category !== filter.category) return false;
      if (filter?.unreadOnly && item.isRead) return false;
      return true;
    });
  }

  public getUnreadCount(): number {
    return this.items.reduce((count, i) => count + (i.isRead ? 0 : 1), 0);
  }
}

export const NOTIFICATION_CATEGORY_META: Record<
  NotificationCategory,
  { label: string; shortTag: string }
> = {
  provider_outage: { label: "Provider Outage", shortTag: "OUTAGE" },
  sync_failed: { label: "Sync Failure", shortTag: "SYNC" },
  db_error: { label: "Database Error", shortTag: "DB" },
  risk_limit: { label: "Risk Limit Hit", shortTag: "RISK" },
  paper_entry: { label: "Paper Entry", shortTag: "PAPER BUY" },
  paper_exit: { label: "Paper Exit", shortTag: "PAPER EXIT" },
  system_recovery: { label: "System Recovery", shortTag: "RECOVERED" },
  stop_activated: { label: "Emergency STOP", shortTag: "STOP" },
};
