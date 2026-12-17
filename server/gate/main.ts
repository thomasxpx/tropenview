/**
 * OpenView's gate: the one process the tunnel points at.
 *
 *   node server/gate/main.ts          (Node 24 runs TypeScript as it is; no build, no dependencies)
 *
 * Run by the systemd user unit `openview-gate.service` (see the unit and install.sh beside this file). It checks the
 * invite cookie, serves `dist/` and passes `/api/*` on to the box service on :3010 under the same origin (gate.ts).
 * Settings, all optional, from the environment:
 *
 *   OPENVIEW_GATE_PORT        3020
 *   OPENVIEW_GATE_HOST        0.0.0.0     (the LAN can try it with an invite; 127.0.0.1 for the tunnel's daemon alone)
 *   OPENVIEW_GATE_STATIC      dist        (the built app)
 *   OPENVIEW_GATE_UPSTREAM    http://127.0.0.1:3010   (the box service)
 *   OPENVIEW_GATE_LAN         "off": no direct access from the LAN, only through the tunnel
 *   OPENVIEW_INVITES_FILE     ~/.local/share/openview/invites.json
 *   OPENVIEW_PUBLIC_URL       https://…   the address the tunnel gives it (requests under that name are the internet)
 *   OPENVIEW_ALERTS_ENV_FILE  ~/.local/share/openview/.env   (OPENVIEW_SYNC_KEY: the box's key, from which the gate's proof is derived)
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { Accounts, ensureSyncKey, parseSyncKey } from '../alerts/accounts.ts';
import { readEnvValue } from '../alerts/telegram.ts';
import { Gate } from './gate.ts';
import { Invites } from './invites.ts';

const env = process.env;
const port = Number(env.OPENVIEW_GATE_PORT) || 3020;
const host = env.OPENVIEW_GATE_HOST || '0.0.0.0';
const staticDir = resolve(env.OPENVIEW_GATE_STATIC || 'dist');
const upstream = (env.OPENVIEW_GATE_UPSTREAM || 'http://127.0.0.1:3010').replace(/\/+$/, '');
const invitesFile = env.OPENVIEW_INVITES_FILE || join(homedir(), '.local', 'share', 'openview', 'invites.json');
const envFile = env.OPENVIEW_ALERTS_ENV_FILE || join(homedir(), '.local', 'share', 'openview', '.env');
const publicUrl = /^https:\/\/[^/\s]+$/.test((env.OPENVIEW_PUBLIC_URL ?? '').trim().replace(/\/+$/, '')) ? (env.OPENVIEW_PUBLIC_URL as string).trim().replace(/\/+$/, '') : null;

const log = (line: string): void => console.log(line);

// The same key as the box service reads (made once in the env file): the proof is derived from it, never stored.
let key: Buffer;
if (env.OPENVIEW_SYNC_KEY) {
  const given = parseSyncKey(env.OPENVIEW_SYNC_KEY);
  if (!given) {
    console.error('OPENVIEW_SYNC_KEY is not 32 bytes of base64.');
    process.exit(1);
  }
  key = given;
} else {
  try {
    key = ensureSyncKey(envFile, readEnvValue);
  } catch (err) {
    console.error(`The box's key could not be read from or added to ${envFile}: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

try {
  readFileSync(join(staticDir, 'index.html'));
} catch {
  log(`gate: ${staticDir} has no index.html yet (run the build): the app's pages answer 404 until it does`);
}

const invites = new Invites(invitesFile);
const gate = new Gate({ invites, staticDir, upstream, secret: Accounts.gateSecret(key), publicUrl, log, lan: env.OPENVIEW_GATE_LAN !== 'off' });

let stopping = false;
function shutdown(signal: string): void {
  if (stopping) return;
  stopping = true;
  log(`${signal}: stopping`);
  gate.close();
  setTimeout(() => process.exit(0), 100);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('uncaughtException', (err) => {
  log(`uncaught: ${err?.stack ?? String(err)}`);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  log(`unhandled rejection: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
});

gate.server.on('error', (err) => {
  log(`gate: ${err.message}`);
  process.exit(1);
});
gate.server.listen(port, host, () => {
  const live = invites.list().filter((i) => i.revoked === null).length;
  log(`openview-gate listening on http://${host}:${port} · files ${staticDir} · service ${upstream} · ${live} invites (${invitesFile}) · public address ${publicUrl ?? 'not set'} · LAN access ${env.OPENVIEW_GATE_LAN === 'off' ? 'off' : 'on'}`);
});