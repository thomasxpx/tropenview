/**
 * The box service as the page reaches it: its address, the person's code that every call carries, and its event
 * stream (`/api/events`), shared by everything on the page that listens to it: the alerts (which open it),
 * TradingView's bars and quotes (services/tv.ts) and the setup's changes from other browsers (services/sync.ts).
 * One stream per page: a browser allows six connections to a host, and every tab holds one.
 */

const ALERTS_URL_KEY = 'openview_alerts_service_v1';
const MARKETS_URL_KEY = 'openview_markets_service_v1';
const ACCOUNT_KEY = 'openview_account_v1';
export const SERVICE_PORT = 3010;
/** The ports the app itself is served on inside the LAN: the built app (3000) and the dev servers. */
const LAN_APP_PORTS = ['3000', '3001', '3002', '3003', '3004'];

/**
 * Where the box service is for a page at this address. On the LAN the app is a static site on port 3000 (or a dev
 * server) and the service answers on port 3010 of the same host. Anywhere else (through the gate: its port on the
 * LAN, the https address a tunnel gives it) the service is the page's own origin, under `/api`: one origin, no
 * address or port of the box in the app.
 */
export function ownServiceUrl(location: Pick<Location, 'protocol' | 'hostname' | 'port' | 'origin'> = window.location): string {
  if (location.protocol === 'http:' && LAN_APP_PORTS.includes(location.port)) return `http://${location.hostname || '127.0.0.1'}:${SERVICE_PORT}`;
  return location.origin;
}

/**
 * The service's address. `openview_alerts_service_v1` in localStorage names another one for the alerts and the
 * account (ui-check points it at a throw-away instance that sends nothing), and `openview_markets_service_v1` one
 * for TradingView's feed; without the second the markets stay on the box's real service, so that every page, also
 * a test's, shares its one TradingView connection.
 */
export function serviceUrl(kind: 'alerts' | 'markets'): string {
  // Read from the settings at most every two seconds: a paint asks for it once per image.
  const now = Date.now();
  if (!urls || now - urls.at > 2000) urls = { alerts: readUrl(ALERTS_URL_KEY), markets: readUrl(MARKETS_URL_KEY), at: now };
  return urls[kind];
}

let urls: { alerts: string; markets: string; at: number } | null = null;

function readUrl(key: string): string {
  try {
    const custom = localStorage.getItem(key);
    if (custom && /^https?:\/\//.test(custom)) return custom.replace(/\/+$/, '');
  } catch {
    /* storage unavailable */
  }
  return ownServiceUrl();
}

// --- the person's code ---------------------------------------------------------------------------------------------

function storedCode(): string | null {
  try {
    const raw = JSON.parse(localStorage.getItem(ACCOUNT_KEY) ?? 'null');
    return raw && typeof raw.code === 'string' && /^\d{6}$/.test(raw.code) ? raw.code : null;
  } catch {
    return null;
  }
}

let code: string | null = storedCode();

/** The code this browser is signed in with: it names the account whose setup, alerts and chats the box serves. */
export function accountCode(): string | null {
  return code;
}

export function setAccountCode(next: string | null): void {
  code = next;
  try {
    if (next) localStorage.setItem(ACCOUNT_KEY, JSON.stringify({ code: next, at: Date.now() }));
    else localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    /* kept for this session only */
  }
}

/** Whether calls to this service carry the code: the service the account lives on (the markets when they are the same one). */
function carriesCode(kind: 'alerts' | 'markets'): boolean {
  return kind === 'alerts' || serviceUrl('markets') === serviceUrl('alerts');
}

/** An address of the service with the code in it, for what cannot set a header: the event stream, an image. */
export function boxUrl(kind: 'alerts' | 'markets', path: string): string {
  const url = `${serviceUrl(kind)}${path}`;
  if (!code || !carriesCode(kind)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}code=${code}`;
}

type LostListener = () => void;
const lostListeners = new Set<LostListener>();
/** Called when the box says it does not know this browser's code (the account was removed). */
export function onAccountLost(listener: LostListener): () => void {
  lostListeners.add(listener);
  return () => {
    lostListeners.delete(listener);
  };
}

/** A call to the service, with the person's code. */
export async function boxFetch(kind: 'alerts' | 'markets', path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const sent = code;
  if (sent && carriesCode(kind)) headers.set('x-openview-code', sent);
  const res = await fetch(`${serviceUrl(kind)}${path}`, { ...init, headers });
  if (res.status === 401 && sent && sent === code && kind === 'alerts') {
    // Not known any more: say so once, to whoever sends the page back to the code's screen.
    res
      .clone()
      .json()
      .then((body) => {
        if (body?.code === 'code') lostListeners.forEach((l) => l());
      })
      .catch(() => undefined);
  }
  return res;
}

// --- the event stream ----------------------------------------------------------------------------------------------

type Hook = (es: EventSource, url: string) => void;
const hooks = new Set<Hook>();
let current: { es: EventSource; url: string } | null = null;

/** The alerts opened a stream: whoever else listens to the service hooks its events on. */
export function announceStream(es: EventSource, url: string): void {
  current = { es, url };
  hooks.forEach((hook) => hook(es, url));
}

export function forgetStream(es: EventSource): void {
  if (current?.es === es) current = null;
}

/** Called with the stream that is open now, and with every stream opened later. */
export function onStream(hook: Hook): () => void {
  hooks.add(hook);
  if (current) hook(current.es, current.url);
  return () => {
    hooks.delete(hook);
  };
}
