#!/usr/bin/env node
/**
 * The box's own commands for the gate and the accounts. Run on the box, as the user the services run as:
 *
 *   node server/gate/cli.ts invites add <label> [--owner] [--out <file>]   a new invite link, printed once
 *   node server/gate/cli.ts invites list                                  id, label, made, last seen, revoked
 *   node server/gate/cli.ts invites revoke <id | label>                   the link and its cookie stop working at once
 *   node server/gate/cli.ts invites prune                                 forget the revoked ones
 *   node server/gate/cli.ts accounts list                                 the accounts (never their codes: the box does not have them)
 *   node server/gate/cli.ts accounts owner <id>                           name the owner's account (the box's default chat, its Alpaca keys, the old alerts)
 *   node server/gate/cli.ts accounts label <id> <text>                    a note for the list
 *   node server/gate/cli.ts accounts remove <id>                          the account, its setup and its alerts are gone
 *
 * `--owner` marks the owner's own invite: the first account made through it is the owner's. `--out <file>` adds the
 * link to a file only this user can read instead of printing it. An account's id may be given by its first
 * characters, as the list shows it.
 *
 * The invites are a file (~/.local/share/openview/invites.json; the gate reads it again within a second). The
 * accounts are asked from the running box service on 127.0.0.1:3010, with a proof derived from the box's key.
 */
import { appendFileSync, chmodSync, closeSync, openSync, readFileSync } from 'node:fs';
import { homedir, networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { Accounts, parseSyncKey } from '../alerts/accounts.ts';
import { readEnvValue } from '../alerts/telegram.ts';
import { Invites } from './invites.ts';

const env = process.env;
const args = process.argv.slice(2);
const flag = (name: string): boolean => {
  const i = args.indexOf(name);
  if (i < 0) return false;
  args.splice(i, 1);
  return true;
};
const option = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const [, value] = args.splice(i, 2);
  return value;
};

const invitesFile = env.OPENVIEW_INVITES_FILE || join(homedir(), '.local', 'share', 'openview', 'invites.json');
const envFile = env.OPENVIEW_ALERTS_ENV_FILE || join(homedir(), '.local', 'share', 'openview', '.env');
const onlineFile = join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'openview', 'online.env');
const service = (env.OPENVIEW_GATE_UPSTREAM || 'http://127.0.0.1:3010').replace(/\/+$/, '');

const read = (file: string): string => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

/** Where a link starts: the public address when the box has one (the units read it from online.env), else the LAN's. */
function baseUrl(): string {
  const named = option('--base') ?? env.OPENVIEW_PUBLIC_URL ?? readEnvValue(read(onlineFile), 'OPENVIEW_PUBLIC_URL');
  if (named) return named.replace(/\/+$/, '');
  for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) return `http://${a.address}:${Number(env.OPENVIEW_GATE_PORT) || 3020}`;
  return `http://127.0.0.1:${Number(env.OPENVIEW_GATE_PORT) || 3020}`;
}

const when = (t: number | null): string => (t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : '-');
const pad = (s: string, n: number): string => (s.length >= n ? s : s + ' '.repeat(n - s.length));

function usage(code = 1): never {
  console.log(
    [
      'node server/gate/cli.ts invites add <label> [--owner] [--out <file>] [--base https://…]',
      'node server/gate/cli.ts invites list | revoke <id|label> | prune',
      'node server/gate/cli.ts accounts list | owner <id> | label <id> <text> | remove <id>',
    ].join('\n')
  );
  process.exit(code);
}

async function admin(method: string, path: string, body?: unknown): Promise<any> {
  const key = parseSyncKey(env.OPENVIEW_SYNC_KEY ?? readEnvValue(read(envFile), 'OPENVIEW_SYNC_KEY'));
  if (!key) throw new Error(`No OPENVIEW_SYNC_KEY in ${envFile}: the box service makes it at its first start.`);
  let res: Response;
  try {
    res = await fetch(`${service}${path}`, {
      method,
      headers: { 'x-openview-admin': Accounts.adminSecret(key), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error(`The box service does not answer on ${service} (systemctl --user status openview-alerts).`);
  }
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `The box service answered ${res.status}.`);
  return data;
}

async function main(): Promise<void> {
  const [group, command, ...rest] = args;
  if (group === 'invites') {
    const invites = new Invites(invitesFile);
    if (command === 'add') {
      const owner = flag('--owner');
      const out = option('--out');
      const upstream = option('--upstream');
      const base = baseUrl();
      const label = args[2];
      if (!label) usage();
      const { invite, token } = invites.add(label, { owner, upstream });
      const link = `${base}/i/${token}`;
      if (out) {
        // A file only this user reads; the link is not printed.
        closeSync(openSync(out, 'a', 0o600));
        chmodSync(out, 0o600);
        appendFileSync(out, `${invite.label}\t${link}\n`);
        console.log(`invite ${invite.id} (${invite.label}${invite.owner ? ', the owner\'s' : ''}) made; its link was added to ${out}`);
      } else {
        console.log(`invite ${invite.id} (${invite.label}${invite.owner ? ', the owner\'s' : ''})`);
        console.log(link);
        console.log('This link is shown once: the box keeps only its hash. Send it to that person alone.');
      }
      return;
    }
    if (command === 'list') {
      const list = invites.list();
      if (list.length === 0) return console.log('no invites');
      console.log(`${pad('id', 10)}${pad('label', 22)}${pad('made', 18)}${pad('last seen', 18)}state`);
      for (const i of list) console.log(`${pad(i.id, 10)}${pad(i.label, 22)}${pad(when(i.created), 18)}${pad(when(i.lastSeen), 18)}${i.revoked ? `revoked ${when(i.revoked)}` : 'live'}${i.owner ? ' · owner' : ''}${i.upstream ? ` · ${i.upstream}` : ''}`);
      return;
    }
    if (command === 'revoke') {
      if (!rest[0]) usage();
      const done = invites.revoke(rest[0]);
      console.log(done ? `invite ${done.id} (${done.label}) revoked: its link and its cookie no longer open anything` : 'no live invite has this id or label');
      if (!done) process.exitCode = 1;
      return;
    }
    if (command === 'prune') return console.log(`${invites.prune()} revoked invites forgotten`);
    usage();
  }
  if (group === 'accounts') {
    if (command === 'list') {
      const data = await admin('GET', '/api/admin/accounts');
      if (data.accounts.length === 0) console.log('no accounts yet');
      else console.log(`${pad('id', 10)}${pad('label', 16)}${pad('made', 18)}${pad('last used', 18)}${pad('through', 26)}${pad('keys', 6)}${pad('size', 10)}${pad('alerts', 8)}chats`);
      for (const a of data.accounts) {
        const through = Object.keys(a.seenVia ?? {}).join(',') || a.via;
        console.log(
          `${pad(a.id.slice(0, 8), 10)}${pad(`${a.label}${a.owner ? ' (owner)' : ''}`, 16)}${pad(when(a.created), 18)}${pad(when(a.lastSeen), 18)}${pad(through.slice(0, 24), 26)}${pad(String(a.keys), 6)}${pad(`${(a.bytes / 1024).toFixed(0)} KB`, 10)}${pad(String(a.alerts), 8)}${a.chats.join(',') || '-'}`
        );
      }
      if (data.unownedAlerts > 0) console.log(`${data.unownedAlerts} alerts from before accounts belong to nobody yet: they become the owner's (accounts owner <id>)`);
      return;
    }
    if (command === 'owner' && rest[0]) {
      const data = await admin('POST', `/api/admin/accounts/${encodeURIComponent(rest[0])}/owner`);
      return console.log(`account ${data.account.id.slice(0, 8)} is the owner's now: the box's default chat, its Alpaca keys and the alerts from before accounts are its own`);
    }
    if (command === 'label' && rest[0]) {
      const data = await admin('POST', `/api/admin/accounts/${encodeURIComponent(rest[0])}/label`, { label: rest.slice(1).join(' ') });
      return console.log(`account ${data.account.id.slice(0, 8)}: ${data.account.label || '(no label)'}`);
    }
    if (command === 'remove' && rest[0]) {
      const data = await admin('DELETE', `/api/admin/accounts/${encodeURIComponent(rest[0])}`);
      return console.log(`account ${data.id.slice(0, 8)} removed with its setup and its alerts`);
    }
    usage();
  }
  usage(group === 'help' || group === '--help' ? 0 : 1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});