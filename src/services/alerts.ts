import { Store, useStore } from '../lib/store';
import type { AlertLogEntry, AlertRecord, AlertSpec } from '../shared/alerts.ts';
import { describeSymbol } from './symbolMeta';
import { sourceLabel, sourceOf } from './symbolIds';
import { announceStream, boxFetch, boxUrl, forgetStream, serviceUrl } from './boxStream';

/**
 * The alerts live on the box: `openview-alerts.service` keeps them, watches the prices and sends the Telegram
 * messages (server/alerts). This is the page's side of it: the REST calls, and one event stream that carries the
 * list, the log and every trigger, so the page never polls.
 *
 * Where the service is: services/boxStream.ts (`serviceUrl`). Every call carries the person's code: the alerts,
 * the log and the chats are those of the account the code names.
 */

const LEGACY_KEY = 'openview_alerts_v1';
const MIGRATED_KEY = 'openview_alerts_migrated_v1';
const CHATS_KEY = 'openview_alert_chats_v1';
function alertsServiceUrl(): string {
  return serviceUrl('alerts');
}

interface AlertsConfig {
  /** The chat a new alert goes to unless others are picked: the box's own chat for its owner, else the first chat the account proved; null when it has none yet. */
  defaultChatId: string | null;
  dryRunChats: string[];
  telegram: { configured: boolean; bot: string | null };
  /** The chats this account proved are its own: the only ones its alerts can be sent to. */
  chats: KnownChat[];
  /** The account of the box's owner (its default chat, its Alpaca keys). */
  owner: boolean;
  /** The app's address on the internet, when the box has one. */
  publicUrl: string | null;
}

interface AlertsState {
  /** connecting until the first answer; offline while the service does not answer. */
  status: 'connecting' | 'online' | 'offline';
  alerts: AlertRecord[];
  log: AlertLogEntry[];
  /** Why a symbol cannot be watched (no keys on the box for its source). */
  unavailable: Record<string, string>;
  config: AlertsConfig | null;
}

const store = new Store<AlertsState>({ status: 'connecting', alerts: [], log: [], unavailable: {}, config: null });

export function useAlerts(): AlertsState {
  return useStore(store);
}

export function useAlertsSlice<S>(selector: (state: AlertsState) => S): S {
  return useStore(store, selector);
}

type AlertsResult<T> = { ok: true; value: T } | { ok: false; error: string };

function offlineText(): string {
  return `The alerts service on the box does not answer (${alertsServiceUrl()}).`;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<AlertsResult<T>> {
  let res: Response;
  try {
    res = await boxFetch('alerts', path, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, error: offlineText() };
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* no JSON body */
  }
  if (!res.ok) return { ok: false, error: typeof data?.error === 'string' ? data.error : `The alerts service returned ${res.status}.` };
  return { ok: true, value: data as T };
}

function applyState(data: any): void {
  if (!data || !Array.isArray(data.alerts)) return;
  store.set({
    status: 'online',
    alerts: data.alerts,
    log: Array.isArray(data.log) ? data.log : [],
    unavailable: data.unavailable ?? {},
    config: data.config ? { ...data.config, chats: Array.isArray(data.config.chats) ? data.config.chats : [], defaultChatId: data.config.defaultChatId ?? null } : null,
  });
  void migrateLegacy();
}

const putAlert = (record: AlertRecord): void => {
  store.set((s) => ({ ...s, alerts: s.alerts.some((a) => a.id === record.id) ? s.alerts.map((a) => (a.id === record.id ? record : a)) : [record, ...s.alerts] }));
};

// --- event stream ------------------------------------------------------------

type FiredListener = (entry: AlertLogEntry) => void;
const firedListeners = new Set<FiredListener>();
let source: EventSource | null = null;
let retryTimer: number | null = null;
/** The wait before the stream is opened again: 3 s after it broke, then 10 s, 20, 40, up to a minute. */
const FIRST_RETRY_MS = 3000;
let retryMs = FIRST_RETRY_MS;
let wakeBound = false;

function connect(): void {
  if (retryTimer !== null) {
    window.clearTimeout(retryTimer);
    retryTimer = null;
  }
  if (typeof EventSource === 'undefined') {
    store.set((s) => ({ ...s, status: 'offline' }));
    return;
  }
  let es: EventSource;
  try {
    // (An event stream cannot carry a header: the code rides in its address.)
    es = new EventSource(boxUrl('alerts', '/api/events'));
  } catch {
    store.set((s) => ({ ...s, status: 'offline' }));
    return;
  }
  source = es;
  // TradingView's bars and quotes travel on this stream too (services/tv.ts hooks its events on).
  announceStream(es, alertsServiceUrl());
  es.addEventListener('state', (e) => {
    retryMs = FIRST_RETRY_MS;
    try {
      applyState(JSON.parse((e as MessageEvent).data));
    } catch {
      /* a broken frame: the next one replaces it */
    }
  });
  es.addEventListener('fired', (e) => {
    try {
      const entry = JSON.parse((e as MessageEvent).data) as AlertLogEntry;
      firedListeners.forEach((l) => l(entry));
    } catch {
      /* ignore */
    }
  });
  es.onerror = () => {
    if (source !== es) return;
    // The stream broke, or the service is not there. The page opens it again on its own schedule: left to itself
    // a browser knocks every few seconds for as long as the service is down.
    es.close();
    forgetStream(es);
    source = null;
    store.set((s) => (s.status === 'offline' ? s : { ...s, status: 'offline' }));
    retryTimer = window.setTimeout(connect, retryMs);
    retryMs = retryMs < 10_000 ? 10_000 : Math.min(60_000, retryMs * 2);
  };
}

/** A tab that comes back (a phone that woke up, a network that returned) asks at once instead of waiting its turn. */
function bindWake(): void {
  if (wakeBound) return;
  wakeBound = true;
  const wake = (): void => {
    if (document.visibilityState === 'visible' && store.get().status === 'offline') Alerts.refresh();
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
}

// --- chats -------------------------------------------------------------------

export interface KnownChat {
  id: string;
  title: string;
}

/** The titles of chats this browser has seen (the account's own chats come from the service: `config.chats`). */
export function knownChats(): KnownChat[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CHATS_KEY) ?? '[]');
    return Array.isArray(raw) ? raw.filter((c) => c && typeof c.id === 'string').map((c) => ({ id: c.id, title: typeof c.title === 'string' ? c.title : '' })) : [];
  } catch {
    return [];
  }
}

export function rememberChat(chat: KnownChat): void {
  try {
    const list = knownChats().filter((c) => c.id !== chat.id);
    localStorage.setItem(CHATS_KEY, JSON.stringify([...list, chat].slice(-20)));
  } catch {
    /* storage unavailable */
  }
}

export function forgetChat(id: string): void {
  try {
    localStorage.setItem(CHATS_KEY, JSON.stringify(knownChats().filter((c) => c.id !== id)));
  } catch {
    /* storage unavailable */
  }
}

interface ChatCheck {
  chatId: string;
  ok: boolean;
  dryRun?: boolean;
  title?: string;
  type?: string;
  error?: string;
  /** The chat is the account's own: alerts can go there. */
  verified?: boolean;
  /** The bot wrote the six digit check into the chat. */
  sent?: boolean;
  /** A test chat is never written to: its check comes back in the answer. */
  check?: string;
}

// --- migration ---------------------------------------------------------------

interface LegacyAlert {
  id: string;
  symbol: string;
  targetPrice: number;
  condition: 'ABOVE' | 'BELOW';
  triggered?: boolean;
}

let migrating: Promise<void> | null = null;

/**
 * Alerts made before the service lived in this browser only (`openview_alerts_v1`). The ones that had not
 * triggered move to the service once, with the default chat: "price at or above the level" is Greater Than,
 * "at or below" is Less Than. The create call carries the old id, so a second run adds nothing.
 */
function migrateLegacy(): Promise<void> {
  if (migrating) return migrating;
  migrating = (async () => {
    let legacy: LegacyAlert[] = [];
    try {
      if (localStorage.getItem(MIGRATED_KEY)) return;
      const raw = JSON.parse(localStorage.getItem(LEGACY_KEY) ?? '[]');
      if (Array.isArray(raw)) legacy = raw.filter((a) => a && typeof a.id === 'string' && typeof a.symbol === 'string' && typeof a.targetPrice === 'number');
    } catch {
      return;
    }
    const chat = store.get().config?.defaultChatId;
    const pending = legacy.filter((a) => !a.triggered);
    let moved = 0;
    for (const old of pending) {
      const meta = describeSymbol(old.symbol);
      const result = await call<AlertRecord>('POST', '/api/alerts', {
        id: `legacy-${old.id.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64),
        symbol: old.symbol,
        ticker: meta.ticker,
        exchange: sourceLabel(sourceOf(old.symbol)),
        precision: null,
        interval: '1m',
        condition: old.condition === 'BELOW' ? 'less' : 'greater',
        value: old.targetPrice,
        trigger: 'once',
        expiresAt: null,
        name: '',
        message: '',
        chats: chat ? [chat] : [],
      });
      if (!result.ok) {
        // The service went away half-way: the rest moves at the next connection.
        migrating = null;
        return;
      }
      putAlert(result.value);
      moved++;
    }
    try {
      localStorage.setItem(MIGRATED_KEY, JSON.stringify({ at: Date.now(), moved }));
    } catch {
      /* storage unavailable */
    }
    if (moved > 0) migratedListeners.forEach((l) => l(moved));
  })();
  return migrating;
}

const migratedListeners = new Set<(count: number) => void>();

// --- public ------------------------------------------------------------------

export const Alerts = {
  /** Opens the event stream; safe to call again. */
  start(): void {
    bindWake();
    if (source || retryTimer !== null) return;
    connect();
  },
  /** Asks again now (the panel's "Refresh now"). */
  refresh(): void {
    if (source) forgetStream(source);
    source?.close();
    source = null;
    retryMs = FIRST_RETRY_MS;
    store.set((s) => ({ ...s, status: s.status === 'online' ? 'online' : 'connecting' }));
    connect();
  },
  onFired(listener: FiredListener): () => void {
    firedListeners.add(listener);
    return () => {
      firedListeners.delete(listener);
    };
  },
  onMigrated(listener: (count: number) => void): () => void {
    migratedListeners.add(listener);
    return () => {
      migratedListeners.delete(listener);
    };
  },
  get: store.get,
  async create(spec: AlertSpec): Promise<AlertsResult<AlertRecord>> {
    const result = await call<AlertRecord>('POST', '/api/alerts', spec);
    if (result.ok) putAlert(result.value);
    return result;
  },
  async update(id: string, spec: AlertSpec): Promise<AlertsResult<AlertRecord>> {
    const result = await call<AlertRecord>('PUT', `/api/alerts/${id}`, spec);
    if (result.ok) putAlert(result.value);
    return result;
  },
  async remove(id: string): Promise<AlertsResult<{ id: string }>> {
    const result = await call<{ id: string }>('DELETE', `/api/alerts/${id}`);
    if (result.ok) store.set((s) => ({ ...s, alerts: s.alerts.filter((a) => a.id !== id) }));
    return result;
  },
  async restart(id: string): Promise<AlertsResult<AlertRecord>> {
    const result = await call<AlertRecord>('POST', `/api/alerts/${id}/restart`);
    if (result.ok) putAlert(result.value);
    return result;
  },
  async stop(id: string): Promise<AlertsResult<AlertRecord>> {
    const result = await call<AlertRecord>('POST', `/api/alerts/${id}/stop`);
    if (result.ok) putAlert(result.value);
    return result;
  },
  async clearLog(): Promise<AlertsResult<{ ok: boolean }>> {
    const result = await call<{ ok: boolean }>('DELETE', '/api/log');
    if (result.ok) store.set((s) => ({ ...s, log: [] }));
    return result;
  },
  /** What Telegram says of one of the account's own chats; nothing is sent to it. */
  async checkChat(chatId: string): Promise<ChatCheck> {
    const result = await call<ChatCheck>('POST', '/api/telegram/check', { chatId });
    if (result.ok) return result.value;
    return { chatId, ok: false, error: result.error };
  },
  /**
   * A chat is the account's once the person proves they read it: the bot writes a six digit check there
   * (`sent`), and `confirmChat` takes it. A chat that is the account's already answers `verified` at once.
   */
  async verifyChat(chatId: string): Promise<ChatCheck> {
    const result = await call<ChatCheck>('POST', '/api/telegram/verify', { chatId });
    if (result.ok) return result.value;
    return { chatId, ok: false, error: result.error };
  },
  async confirmChat(chatId: string, check: string): Promise<ChatCheck> {
    const result = await call<ChatCheck>('POST', '/api/telegram/confirm', { chatId, check: check.replace(/\D/g, '') });
    if (result.ok) return result.value;
    return { chatId, ok: false, error: result.error };
  },
  /** The account lets go of a chat: its alerts are no longer sent there. */
  async forgetChat(chatId: string): Promise<boolean> {
    const result = await call<{ ok: boolean }>('DELETE', `/api/telegram/chats/${encodeURIComponent(chatId)}`);
    return result.ok && result.value.ok;
  },
};
