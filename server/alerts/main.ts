/**
 * OpenView alerts service: watches prices on the box, fires alerts, sends them to Telegram.
 *
 *   node server/alerts/main.ts          (Node 24 runs TypeScript as it is; no build, no dependencies)
 *
 * Run by the systemd user unit `openview-alerts.service` (see openview-alerts.service and install.sh beside this
 * file). Settings, all optional, from the environment:
 *
 *   OPENVIEW_ALERTS_PORT           3010
 *   OPENVIEW_ALERTS_HOST           0.0.0.0
 *   OPENVIEW_ALERTS_FILE           ~/.local/share/openview/alerts.json
 *   OPENVIEW_ALERTS_ENV_FILE       ~/.local/share/openview/.env      (TELEGRAM_BOT_TOKEN, and Alpaca keys if any)
 *   OPENVIEW_ALERTS_DEFAULT_CHAT   unset               (pre-checked in the app's alert dialog)
 *   OPENVIEW_ALERTS_DRYRUN_CHATS   chat ids never sent to, comma separated; * for all
 *   OPENVIEW_ALERTS_APP_URL        http://<LAN address>:3000   (the link in a message; "none" for no link)
 *   OPENVIEW_PUBLIC_URL            https://…   the app's address on the internet once it has one: the link in a
 *                                  message and the QR of a code point there
 *   OPENVIEW_ALERTS_ORIGINS        the page origins let in on the LAN; default: this box's addresses on ports 3000-3004
 *   OPENVIEW_ACCOUNTS_DIR          ~/.local/share/openview/accounts   (each person's setup, chats and images list)
 *   OPENVIEW_SYNC_KEY              the box's key (32 bytes, base64): account ids, the stored API keys, the gate's
 *                                  proof. Normally read from the env file, where it is made once; a throw-away
 *                                  instance is given its own here
 *   OPENVIEW_TV_OPEN_PER_MIN       12   (new TradingView series a minute, for everyone together)
 *   OPENVIEW_TV_MAX_PER_ACCOUNT    15   (TradingView series one account has open at once)
 *   OPENVIEW_TV_URL                TradingView's feed (markets.ts, tvfeed.ts); "off" never connects
 *   OPENVIEW_TV_CACHE_DIR          ~/.local/share/openview/tv   (bars, symbol facts, FRED series)
 *   OPENVIEW_TV_MAX_SERIES         40   (chart series open at once on the one socket)
 *   OPENVIEW_CONTENT_DIR           ~/.local/share/openview      (images/, posts/, ideas/ of the Content tools)
 *   OPENVIEW_X_URL                 X's embed host (content.ts); "off" never asks X
 *   OPENVIEW_X_IMAGES_URL          X's picture host, where a post's avatar is taken from
 *   OPENVIEW_TV_IDEAS_URL          TradingView's site, asked for ideas; "off" never asks it
 *   OPENVIEW_TV_IDEA_IMAGES_URL    TradingView's picture host, where an idea's avatar is taken from
 *   OPENVIEW_OI                    "off": no open interest is recorded or fetched (oi.ts)
 *   OPENVIEW_OI_DIR                ~/.local/share/openview/oi   (Hyperliquid's recorded series, OKX's history)
 *   OPENVIEW_OI_SEED               Hyperliquid coins recorded whatever the pages show; default BTC,ETH,SOL,HYPE
 *   OPENVIEW_OI_HL_URL             Hyperliquid's API host; "off" records nothing
 *   OPENVIEW_OI_OKX_URL            OKX's API host; "off" never asks OKX
 */
import { readFileSync } from 'node:fs';
import { homedir, hostname, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_CHAT_ID } from '../../src/shared/alerts.ts';
import { Accounts, ensureSyncKey, parseSyncKey } from './accounts.ts';
import { Content } from './content.ts';
import { AlertsCore } from './core.ts';
import { Fallback } from './fallback.ts';
import { Feeds } from './feeds.ts';
import { Fred } from './fred.ts';
import { AlertsHttp, symbolRefusalFor } from './http.ts';
import { Markets } from './markets.ts';
import { OI_SEED, OpenInterest } from './oi.ts';
import { loadStore, saveStore } from './store.ts';
import { Telegram, readEnvValue } from './telegram.ts';
import { TvFeed } from './tvfeed.ts';
import { TvSearch } from './tvsearch.ts';

const env = process.env;
const port = Number(env.OPENVIEW_ALERTS_PORT) || 3010;
const host = env.OPENVIEW_ALERTS_HOST || '0.0.0.0';
const file = env.OPENVIEW_ALERTS_FILE || join(homedir(), '.local', 'share', 'openview', 'alerts.json');
const envFile = env.OPENVIEW_ALERTS_ENV_FILE || join(homedir(), '.local', 'share', 'openview', '.env');
const defaultChatId = env.OPENVIEW_ALERTS_DEFAULT_CHAT || DEFAULT_CHAT_ID;
const dryRunChats = (env.OPENVIEW_ALERTS_DRYRUN_CHATS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

const lan = lanAddresses();
/** The app's address on the internet, when the gate has one ("https://openview.example"). */
const publicUrl = /^https:\/\/[^/\s]+$/.test((env.OPENVIEW_PUBLIC_URL ?? '').trim().replace(/\/+$/, '')) ? (env.OPENVIEW_PUBLIC_URL as string).trim().replace(/\/+$/, '') : null;
// A message's link opens anywhere when it names the public address; without one it names the LAN's, as before.
const appUrl = env.OPENVIEW_ALERTS_APP_URL === 'none' ? null : publicUrl || env.OPENVIEW_ALERTS_APP_URL || `http://${lan[0] ?? '127.0.0.1'}:3000`;
const listedOrigins = env.OPENVIEW_ALERTS_ORIGINS
  ? env.OPENVIEW_ALERTS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  : null;
let ownOrigins: string[] = [];
let ownOriginsAt = 0;
/**
 * The page origins let in. Without a list in the environment: the app's ports on this box's names and addresses
 * (a browser sends the host name in lower case), read again every 30 s, since a new DHCP lease may move the box.
 */
function origins(): string[] {
  if (listedOrigins) return listedOrigins;
  const now = Date.now();
  if (now - ownOriginsAt > 30_000) {
    ownOriginsAt = now;
    const name = hostname().toLowerCase();
    ownOrigins = ['127.0.0.1', 'localhost', name, `${name}.local`, ...lanAddresses()].flatMap((h) => [3000, 3001, 3002, 3003, 3004].map((p) => `http://${h}:${p}`));
  }
  return ownOrigins;
}

// The secrets are read once, here, and handed to the two modules that use them. They are never printed.
let envText = '';
try {
  envText = readFileSync(envFile, 'utf8');
} catch {
  /* no env file: Telegram stays off until there is one */
}
const token = readEnvValue(envText, 'TELEGRAM_BOT_TOKEN') ?? env.TELEGRAM_BOT_TOKEN ?? null;
const alpacaKeyId = readEnvValue(envText, 'APCA_API_KEY_ID') ?? readEnvValue(envText, 'ALPACA_API_KEY_ID') ?? env.APCA_API_KEY_ID ?? env.ALPACA_API_KEY_ID ?? null;
const alpacaSecret = readEnvValue(envText, 'APCA_API_SECRET_KEY') ?? readEnvValue(envText, 'ALPACA_API_SECRET_KEY') ?? env.APCA_API_SECRET_KEY ?? env.ALPACA_API_SECRET_KEY ?? null;

let telegram: Telegram | null = null;
const log = (line: string): void => {
  // journald stamps the lines; the token is taken out of anything that might carry it.
  console.log(telegram ? telegram.redact(line) : line);
};

telegram = new Telegram({ token, dryRunChats, log });
const tg = telegram;

// The box's key: made once and kept in the env file (never printed). A throw-away instance brings its own.
let syncKey: Buffer;
if (env.OPENVIEW_SYNC_KEY) {
  const given = parseSyncKey(env.OPENVIEW_SYNC_KEY);
  if (!given) {
    console.error('OPENVIEW_SYNC_KEY is not 32 bytes of base64.');
    process.exit(1);
  }
  syncKey = given;
} else {
  try {
    syncKey = ensureSyncKey(envFile, readEnvValue);
  } catch (err) {
    console.error(`The sync key could not be read from or added to ${envFile}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
const accountsDir = env.OPENVIEW_ACCOUNTS_DIR || join(homedir(), '.local', 'share', 'openview', 'accounts');
const accounts = new Accounts({ dir: accountsDir, key: syncKey, log, ownerChatId: defaultChatId });

let http: AlertsHttp | null = null;
let feeds: Feeds | null = null;

const core = new AlertsCore({
  load: () => loadStore(file, log),
  save: (data) => saveStore(file, data),
  send: (chatId, text, done) => tg.send(chatId, text, done),
  now: Date.now,
  appUrl,
  log,
  onChange: () => http?.broadcastState(),
  onFired: (entry) => http?.broadcastFired(entry),
  onSymbols: (symbols) => feeds?.setSymbols(symbols),
  // An account's alerts go to the chats that person proved to be theirs, and to no other. The alerts from before
  // accounts existed (no account yet) keep the chats they were given.
  chatAllowed: (account, chatId) => account === null || accounts.chatVerified(account, chatId),
  symbolRefusal: (account, symbol) => symbolRefusalFor(accounts, account, symbol),
  maxPerAccount: accounts.limits.alerts,
});

// What was the box's before accounts existed (the alerts, their chats) is its owner's from the moment there is one.
const adoptFor = (ownerId: string): void => {
  accounts.grandfather(ownerId, core.unownedChats());
  core.adopt(ownerId);
};
accounts.onOwner((owner) => adoptFor(owner.id));
accounts.onRemoved((id) => {
  core.removeAccount(id);
  http?.dropAccount(id);
});
const ownerNow = accounts.ownerId();
if (ownerNow) adoptFor(ownerNow);

// TradingView's feed: one socket for the whole service, opened with the first chart, watchlist row or alert that
// needs it. Its bars and the FRED series are kept beside the alerts.
const tvCacheDir = env.OPENVIEW_TV_CACHE_DIR || join(homedir(), '.local', 'share', 'openview', 'tv');
const tv = new TvFeed({
  url: env.OPENVIEW_TV_URL === undefined || env.OPENVIEW_TV_URL === '' ? undefined : env.OPENVIEW_TV_URL,
  cacheDir: tvCacheDir,
  log,
  maxSeries: Number(env.OPENVIEW_TV_MAX_SERIES) || undefined,
  openPerMinute: Number(env.OPENVIEW_TV_OPEN_PER_MIN) || undefined,
  maxPerAccount: Number(env.OPENVIEW_TV_MAX_PER_ACCOUNT) || undefined,
});
const fred = new Fred({ cacheDir: tvCacheDir, log });

feeds = new Feeds({
  onTick: (symbol, price, time) => core.tick(symbol, price, time),
  log,
  alpacaKeys: alpacaKeyId && alpacaSecret ? { keyId: alpacaKeyId, secret: alpacaSecret } : null,
  tv,
});
const liveFeeds = feeds;

http = new AlertsHttp({
  core,
  telegram: tg,
  feeds,
  accounts,
  origins,
  defaultChatId,
  dryRunChats,
  startedAt: Date.now(),
  log,
  gateSecret: Accounts.gateSecret(syncKey),
  adminSecret: Accounts.adminSecret(syncKey),
  publicUrl,
});
const web = http;
const markets = new Markets({
  feed: tv,
  search: new TvSearch({ log }),
  fred,
  fallback: new Fallback({ fred, log }),
  log,
  sendTo: (client, event, data) => web.sendTo(client, event, data),
});
web.setMarkets(markets);

// Pasted images, X posts and TradingView ideas: kept on the box, each asked for once.
const hostOf = (value: string | undefined): string | null | undefined => (value === undefined || value === '' ? undefined : value === 'off' ? null : value.replace(/\/+$/, ''));
const contentDir = env.OPENVIEW_CONTENT_DIR || join(homedir(), '.local', 'share', 'openview');
web.setContent(
  new Content({
    dir: contentDir,
    log,
    xUrl: hostOf(env.OPENVIEW_X_URL),
    ideasUrl: hostOf(env.OPENVIEW_TV_IDEAS_URL),
    xImagesUrl: hostOf(env.OPENVIEW_X_IMAGES_URL) ?? undefined,
    ideaImagesUrl: hostOf(env.OPENVIEW_TV_IDEA_IMAGES_URL) ?? undefined,
  })
);

// Open interest for the liquidation heatmap: Hyperliquid's is recorded here every 5 minutes (one request per dex),
// OKX's history is fetched here because a page may not read it.
const oiHost = (value: string | undefined, fallback: string): string | null => {
  const named = hostOf(value);
  return named === undefined ? fallback : named;
};
const oi =
  env.OPENVIEW_OI === 'off'
    ? null
    : new OpenInterest({
        dir: env.OPENVIEW_OI_DIR || join(homedir(), '.local', 'share', 'openview', 'oi'),
        log,
        hlUrl: oiHost(env.OPENVIEW_OI_HL_URL, 'https://api.hyperliquid.xyz'),
        okxUrl: oiHost(env.OPENVIEW_OI_OKX_URL, 'https://www.okx.com'),
        seed: env.OPENVIEW_OI_SEED === undefined ? OI_SEED : env.OPENVIEW_OI_SEED.split(',').map((s) => s.trim()).filter(Boolean),
      });
web.setOi(oi);

const clock = setInterval(() => core.clock(Date.now(), (symbol) => liveFeeds.live(symbol)), 1000);
const flusher = setInterval(() => core.flush(), 60_000);

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log(`${signal}: saving ${core.alerts.length} alerts and stopping`);
  clearInterval(clock);
  clearInterval(flusher);
  core.save();
  accounts.flush();
  markets.close();
  oi?.close();
  tv.close();
  web.close();
  // Open sockets would keep the process alive; everything that matters is on disk.
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  log(`uncaught: ${err?.stack ?? String(err)}`);
  try {
    core.save();
  } catch {
    /* nothing more to do */
  }
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  log(`unhandled rejection: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});

web.server.on('error', (err) => {
  log(`http: ${err.message}`);
  process.exit(1);
});
web.server.listen(port, host, () => {
  const active = core.activeSymbols();
  log(
    `openview-alerts listening on http://${host}:${port} · ${core.alerts.length} alerts (${active.length} symbols watched) · ${accounts.list().length} accounts (${accounts.ownerId() ? 'one is the owner\'s' : 'no owner yet'}) · file ${file} · telegram ${
      tg.configured ? 'token read' : 'NO TOKEN'
    } · default chat ${defaultChatId} · dry-run chats ${dryRunChats.join(',') || 'none'} · link ${appUrl ?? 'none'} · TradingView feed ${
      tv.enabled() ? `on (cache ${tvCacheDir})` : 'off'
    }`
  );
  liveFeeds.setSymbols(active);
  if (oi) {
    log(`oi: recording Hyperliquid's open interest every 5 min for ${oi.watched().join(', ') || 'no coin yet'}`);
    oi.start();
  }
  if (tg.configured) void learnBot(0);
});

/** The bot's name, for the app's "add @bot to the group" line. Asked again (after 30 s, then up to 10 min apart) until Telegram answers: the box may start before its network is up. */
async function learnBot(attempt: number): Promise<void> {
  const me = await tg.getMe();
  if (me.ok && me.username) {
    web.setBotName(me.username);
    log(`telegram: bot @${me.username}`);
    web.broadcastState();
    return;
  }
  const wait = Math.min(600_000, 30_000 * 2 ** attempt);
  log(`telegram: getMe failed: ${me.error ?? 'unknown'}; asking again in ${Math.round(wait / 1000)} s`);
  if (!stopping) setTimeout(() => void learnBot(attempt + 1), wait).unref();
}