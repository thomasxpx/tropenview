/**
 * The alerts themselves: the list, what a price does to it, what a trigger sets off.
 *
 * Nothing here touches the network or the clock directly: prices come in through `tick`, time through `clock`,
 * messages leave through `deps.send`. The tests drive it that way.
 */
import { randomUUID } from 'node:crypto';
import {
  FREQUENT_LIMIT,
  alertDescription,
  alertTelegramText,
  newAlertState,
  onTick,
  onTime,
  parseAlertSpec,
  type AlertDelivery,
  type AlertFire,
  type AlertLogEntry,
  type AlertRecord,
  type AlertSpec,
} from '../../src/shared/alerts.ts';
import type { Saved } from './store.ts';

const MAX_ALERTS = 500;
/** Log entries kept per account (and for the alerts from before accounts). */
const MAX_LOG = 200;
/** Alerts one account keeps, unless the service is told another number. */
const MAX_ALERTS_PER_ACCOUNT = 100;

interface CoreDeps {
  load: () => Saved | null;
  save: (data: Saved) => void;
  /** Queues one Telegram message; `done` gets the final result. */
  send: (chatId: string, text: string, done: (delivery: AlertDelivery) => void) => void;
  now: () => number;
  /** "http://192.168.1.100:3000", for the link in a message; null for none. */
  appUrl: string | null;
  log: (line: string) => void;
  /** The list or the log changed. */
  onChange?: () => void;
  onFired?: (entry: AlertLogEntry) => void;
  /** The set of symbols with an active alert changed. */
  onSymbols?: (symbols: string[]) => void;
  /**
   * Whether an account's alerts may go to a chat: only to the chats that person proved to be theirs. `account` is
   * null for an alert from before accounts existed. Asked when an alert is saved and again when it fires; without
   * it every chat is allowed (the tests of the watching itself).
   */
  chatAllowed?: (account: string | null, chatId: string) => boolean;
  /** Why an account may not watch a symbol (a source whose keys on the box are the owner's alone), or null. */
  symbolRefusal?: (account: string | null, symbol: string) => string | null;
  maxPerAccount?: number;
}

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

const fail = (status: number, error: string): Result<never> => ({ ok: false, status, error });

/** The fields whose change makes what the watcher remembers meaningless. */
const WATCHED: Array<keyof AlertSpec> = ['symbol', 'condition', 'value', 'value2', 'trigger', 'interval'];

export class AlertsCore {
  alerts: AlertRecord[] = [];
  log: AlertLogEntry[] = [];
  private deps: CoreDeps;
  private recent = new Map<string, number[]>();
  private symbolsKey = '';
  /** Prices moved what is remembered since the last save. */
  private dirty = false;

  constructor(deps: CoreDeps) {
    this.deps = deps;
    const saved = deps.load();
    if (saved) {
      this.alerts = saved.alerts
        .filter((a) => a && typeof a.id === 'string' && typeof a.symbol === 'string')
        .map((a) => ({ ...a, account: typeof a.account === 'string' ? a.account : null, state: a.state ?? newAlertState() }));
      this.log = saved.log.map((e) => ({ ...e, account: typeof e.account === 'string' ? e.account : null }));
      // A send that was waiting when the service stopped never got its answer.
      const lost = (d: AlertDelivery): AlertDelivery => (d.ok === null ? { ...d, ok: false, error: 'The service restarted before this message was sent.' } : d);
      for (const a of this.alerts) a.deliveries = (a.deliveries ?? []).map(lost);
      for (const e of this.log) e.deliveries = (e.deliveries ?? []).map(lost);
    }
    this.symbolsKey = this.activeSymbols().join('\n');
  }

  activeSymbols(): string[] {
    return [...new Set(this.alerts.filter((a) => a.status === 'active').map((a) => a.symbol))].sort();
  }

  /** An alert by its id; with `account` given, only when it is that account's (another's does not exist for it). */
  get(id: string, account?: string | null): AlertRecord | undefined {
    const record = this.alerts.find((a) => a.id === id);
    if (record && account !== undefined && (record.account ?? null) !== account) return undefined;
    return record;
  }

  /** The alerts and the log of one account. */
  alertsOf(account: string | null): AlertRecord[] {
    return this.alerts.filter((a) => (a.account ?? null) === account);
  }

  logOf(account: string | null): AlertLogEntry[] {
    return this.log.filter((e) => (e.account ?? null) === account);
  }

  /** The chats of the alerts that belong to nobody yet (made before accounts existed). */
  unownedChats(): string[] {
    return [...new Set(this.alertsOf(null).flatMap((a) => a.chats))];
  }

  /** The alerts and log entries from before accounts existed become this account's. Returns how many alerts. */
  adopt(account: string): number {
    let n = 0;
    for (const a of this.alerts) {
      if ((a.account ?? null) === null) {
        a.account = account;
        n++;
      }
    }
    let entries = 0;
    for (const e of this.log) {
      if ((e.account ?? null) === null) {
        e.account = account;
        entries++;
      }
    }
    if (n + entries > 0) {
      this.deps.log(`alerts: ${n} alerts and ${entries} log entries from before accounts now belong to account ${account.slice(0, 6)}…`);
      this.changed();
    }
    return n;
  }

  /** An account is gone: so are its alerts and its log. */
  removeAccount(account: string): number {
    const before = this.alerts.length;
    for (const a of this.alerts) if (a.account === account) this.recent.delete(a.id);
    this.alerts = this.alerts.filter((a) => a.account !== account);
    this.log = this.log.filter((e) => e.account !== account);
    this.changed();
    return before - this.alerts.length;
  }

  /** What stands in the way of saving this spec for this account: a chat that is not theirs, a symbol they may not watch. */
  private refusal(spec: AlertSpec, account: string | null): Result<never> | null {
    const why = this.deps.symbolRefusal?.(account, spec.symbol);
    if (why) return fail(403, why);
    const allowed = this.deps.chatAllowed;
    if (allowed) {
      const bad = spec.chats.find((chatId) => !allowed(account, chatId));
      if (bad !== undefined) return fail(403, `Chat ${bad} is not verified for this account: add it under Notifications and type the check the bot sends there.`);
    }
    return null;
  }

  // --- changes from the app --------------------------------------------------

  create(raw: unknown, account: string | null = null): Result<AlertRecord> {
    const now = this.deps.now();
    let wantId = raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : undefined;
    if (wantId !== undefined && (typeof wantId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(wantId))) return fail(400, 'An alert id is up to 64 letters, digits, - or _.');
    if (typeof wantId === 'string') {
      // Sent twice (a migration that ran again): the alert that is there is the answer.
      const existing = this.get(wantId);
      if (existing && (existing.account ?? null) === account) return { ok: true, value: existing };
      // Another account's alert has this id: this one gets an id of its own.
      if (existing) wantId = undefined;
    }
    if (this.alerts.length >= MAX_ALERTS) return fail(400, `The service keeps up to ${MAX_ALERTS} alerts.`);
    const perAccount = this.deps.maxPerAccount ?? MAX_ALERTS_PER_ACCOUNT;
    if (account !== null && this.alertsOf(account).length >= perAccount) return fail(400, `An account keeps up to ${perAccount} alerts. Delete one first.`);
    const parsed = parseAlertSpec(raw, now);
    if (!parsed.ok) return fail(400, parsed.error);
    const refused = this.refusal(parsed.spec, account);
    if (refused) return refused;
    const record: AlertRecord = {
      ...parsed.spec,
      account,
      id: typeof wantId === 'string' ? wantId : randomUUID().replace(/-/g, '').slice(0, 16),
      createdAt: now,
      updatedAt: now,
      status: 'active',
      stopReason: null,
      fireCount: 0,
      lastFiredAt: null,
      lastFiredPrice: null,
      deliveries: [],
      state: newAlertState(),
    };
    this.alerts.unshift(record);
    this.deps.log(`alert created ${record.id} ${alertDescription(record)} trigger=${record.trigger} chats=${record.chats.join(',') || '-'}`);
    this.changed();
    return { ok: true, value: record };
  }

  /** Saves the dialog's fields over an alert. As on TradingView, saving a stopped alert starts it again. */
  update(id: string, raw: unknown, account?: string | null): Result<AlertRecord> {
    const record = this.get(id, account);
    if (!record) return fail(404, 'Alert does not exist.');
    const now = this.deps.now();
    const parsed = parseAlertSpec(raw, now);
    if (!parsed.ok) return fail(400, parsed.error);
    const refused = this.refusal(parsed.spec, record.account ?? null);
    if (refused) return refused;
    const rewatch = record.status !== 'active' || WATCHED.some((k) => parsed.spec[k] !== record[k]);
    Object.assign(record, parsed.spec, { updatedAt: now, status: 'active', stopReason: null });
    if (rewatch) {
      record.state = newAlertState();
      this.recent.delete(id);
    }
    this.deps.log(`alert edited ${id} ${alertDescription(record)} trigger=${record.trigger} chats=${record.chats.join(',') || '-'}`);
    this.changed();
    return { ok: true, value: record };
  }

  remove(id: string, account?: string | null): Result<{ id: string }> {
    const index = this.get(id, account) ? this.alerts.findIndex((a) => a.id === id) : -1;
    if (index < 0) return fail(404, 'Alert does not exist.');
    this.alerts.splice(index, 1);
    this.recent.delete(id);
    this.deps.log(`alert removed ${id}`);
    this.changed();
    return { ok: true, value: { id } };
  }

  /** Watches a stopped alert again from the next price, as if it had just been made. */
  restart(id: string, account?: string | null): Result<AlertRecord> {
    const record = this.get(id, account);
    if (!record) return fail(404, 'Alert does not exist.');
    const now = this.deps.now();
    // An expired alert gets the time it was given again, counted from now.
    if (record.expiresAt !== null && record.expiresAt <= now) record.expiresAt = now + Math.max(3_600_000, record.expiresAt - record.updatedAt);
    Object.assign(record, { status: 'active', stopReason: null, updatedAt: now, state: newAlertState() });
    this.recent.delete(id);
    this.deps.log(`alert restarted ${id}`);
    this.changed();
    return { ok: true, value: record };
  }

  stop(id: string, account?: string | null): Result<AlertRecord> {
    const record = this.get(id, account);
    if (!record) return fail(404, 'Alert does not exist.');
    if (record.status === 'active') {
      Object.assign(record, { status: 'stopped', stopReason: 'manual', updatedAt: this.deps.now() });
      this.deps.log(`alert stopped ${id}`);
      this.changed();
    }
    return { ok: true, value: record };
  }

  /** Clears the log: one account's when one is named, else all of it. */
  clearLog(account?: string | null): void {
    this.log = account === undefined ? [] : this.log.filter((e) => (e.account ?? null) !== account);
    this.changed();
  }

  // --- prices and time -------------------------------------------------------

  tick(symbol: string, price: number, time: number): void {
    for (const alert of this.alerts) {
      if (alert.status !== 'active' || alert.symbol !== symbol) continue;
      const fire = onTick(alert, alert.state, price, time);
      this.dirty = true;
      if (fire) this.trigger(alert, fire);
    }
  }

  /** Once a second: expirations, and the bars that closed without a newer price. */
  clock(now: number, isLive: (symbol: string) => boolean): void {
    let changed = false;
    for (const alert of this.alerts) {
      if (alert.status !== 'active') continue;
      if (alert.expiresAt !== null && now >= alert.expiresAt) {
        Object.assign(alert, { status: 'stopped', stopReason: 'expired', updatedAt: now });
        this.deps.log(`alert expired ${alert.id}`);
        changed = true;
        continue;
      }
      if (alert.trigger !== 'bar_close' || !isLive(alert.symbol)) continue;
      const fire = onTime(alert, alert.state, now);
      if (fire) this.trigger(alert, fire);
    }
    if (changed) this.changed();
  }

  private trigger(alert: AlertRecord, fire: AlertFire): void {
    // TradingView's guard: an alert that triggers more than 15 times in 3 minutes is stopped.
    const times = (this.recent.get(alert.id) ?? []).filter((t) => fire.time - t < FREQUENT_LIMIT.windowMs);
    times.push(fire.time);
    this.recent.set(alert.id, times);
    if (times.length > FREQUENT_LIMIT.count) {
      Object.assign(alert, { status: 'stopped', stopReason: 'frequent', updatedAt: fire.time });
      this.deps.log(`alert stopped ${alert.id}: it triggered more than ${FREQUENT_LIMIT.count} times in ${FREQUENT_LIMIT.windowMs / 60_000} minutes`);
      this.changed();
      return;
    }
    alert.fireCount++;
    alert.lastFiredAt = fire.time;
    alert.lastFiredPrice = fire.price;
    alert.deliveries = alert.chats.map((chatId) => ({ chatId, ok: null }));
    if (alert.trigger === 'once') Object.assign(alert, { status: 'stopped', stopReason: 'triggered' });
    const owner = alert.account ?? null;
    const entry: AlertLogEntry = {
      id: randomUUID().replace(/-/g, '').slice(0, 16),
      account: owner,
      alertId: alert.id,
      symbol: alert.symbol,
      ticker: alert.ticker,
      exchange: alert.exchange,
      name: alert.name,
      description: alertDescription(alert),
      message: alert.message,
      price: fire.price,
      precision: alert.precision,
      time: fire.time,
      deliveries: alert.chats.map((chatId) => ({ chatId, ok: null })),
    };
    this.log.unshift(entry);
    // Each account keeps its own last entries: one busy account does not push another's out.
    let kept = 0;
    this.log = this.log.filter((e) => (e.account ?? null) !== owner || ++kept <= MAX_LOG);
    this.deps.log(`alert fired ${alert.id} ${entry.description} price=${fire.price} count=${alert.fireCount} chats=${alert.chats.join(',') || '-'}`);
    this.changed();
    this.deps.onFired?.(entry);

    const text = alertTelegramText(alert, fire, this.deps.appUrl);
    const firedAt = fire.time;
    for (const chatId of alert.chats) {
      const done = (delivery: AlertDelivery): void => {
        const put = (list: AlertDelivery[]) => {
          const i = list.findIndex((d) => d.chatId === chatId);
          if (i >= 0) list[i] = delivery;
        };
        put(entry.deliveries);
        // The row shows the sends of its last trigger only.
        const current = this.get(alert.id);
        if (current && current.lastFiredAt === firedAt) put(current.deliveries);
        this.changed();
      };
      // Asked again at the moment of sending: a chat the person has since removed gets nothing.
      if (this.deps.chatAllowed && !this.deps.chatAllowed(owner, chatId)) {
        this.deps.log(`alert ${alert.id}: chat ${chatId} is not verified for its account, nothing sent`);
        done({ chatId, ok: false, error: 'This chat is not verified for this account.', at: fire.time });
        continue;
      }
      this.deps.send(chatId, text, done);
    }
  }

  // --- saving ----------------------------------------------------------------

  private snapshot(): Saved {
    return { version: 1, savedAt: this.deps.now(), alerts: this.alerts, log: this.log };
  }

  private changed(): void {
    this.save();
    const symbols = this.activeSymbols();
    const key = symbols.join('\n');
    if (key !== this.symbolsKey) {
      this.symbolsKey = key;
      this.deps.onSymbols?.(symbols);
    }
    this.deps.onChange?.();
  }

  save(): void {
    this.dirty = false;
    try {
      this.deps.save(this.snapshot());
    } catch (err) {
      this.deps.log(`store: save failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Last prices and bar marks are saved once a minute and at shutdown, not on every price. */
  flush(): void {
    if (this.dirty) this.save();
  }
}