/**
 * Telegram Bot API, `sendMessage` through one queue:
 *
 * - never more than one request a second, whatever the number of alerts and chats;
 * - 429: wait the `retry_after` the API names, then send again;
 * - a network error, a timeout or a 5xx: again after 2 s, 4 s, 8 s ... up to 5 min, at most `maxAttempts` times;
 * - any other refusal (chat not found, bot is not a member, bot was blocked) is final and its description is kept
 *   for the alert's row;
 * - a chat listed as dry-run is never sent to: the send is recorded as done, with no message id.
 *
 * The bot token stays in this module: it is never logged, never part of an error text, never served.
 */
import type { AlertDelivery } from '../../src/shared/alerts.ts';

export interface TelegramOptions {
  token: string | null;
  /** Chat ids that are never sent to; '*' for every chat. */
  dryRunChats: string[];
  log: (line: string) => void;
  minGapMs?: number;
  maxAttempts?: number;
  maxQueue?: number;
  timeoutMs?: number;
  /** For tests. */
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface Job {
  chatId: string;
  text: string;
  done: (delivery: AlertDelivery) => void;
  attempts: number;
  notBefore: number;
}

export interface ChatInfo {
  ok: boolean;
  dryRun?: boolean;
  /** "Example", "Trading group" */
  title?: string;
  /** private, group, supergroup, channel */
  type?: string;
  error?: string;
}

const API = 'https://api.telegram.org';

export class Telegram {
  private queue: Job[] = [];
  private running = false;
  private nextAt = 0;
  private token: string | null;
  private dry: Set<string>;
  private log: (line: string) => void;
  private minGapMs: number;
  private maxAttempts: number;
  private maxQueue: number;
  private timeoutMs: number;
  private fetchImpl: typeof fetch;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  /** Sent / refused since the start, for /api/health. */
  stats = { sent: 0, failed: 0, dryRun: 0, retries: 0 };

  constructor(options: TelegramOptions) {
    this.token = options.token;
    this.dry = new Set(options.dryRunChats);
    this.log = options.log;
    this.minGapMs = options.minGapMs ?? 1050;
    this.maxAttempts = options.maxAttempts ?? 8;
    this.maxQueue = options.maxQueue ?? 100;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  get configured(): boolean {
    return !!this.token;
  }

  isDryRun(chatId: string): boolean {
    return this.dry.has('*') || this.dry.has(chatId);
  }

  pending(): number {
    return this.queue.length;
  }

  /** Takes the token out of anything that is about to be logged or served. */
  redact(text: string): string {
    return this.token ? text.split(this.token).join('<token>') : text;
  }

  /** Queues one message; `done` is called once, with the final result. `quiet`: the text is never written to the log (a check code). */
  send(chatId: string, text: string, done: (delivery: AlertDelivery) => void, options: { quiet?: boolean } = {}): void {
    if (this.isDryRun(chatId)) {
      this.stats.dryRun++;
      this.log(`telegram dry-run chat=${chatId} text=${options.quiet ? '(not logged)' : JSON.stringify(text)}`);
      done({ chatId, ok: true, dryRun: true, at: this.now() });
      return;
    }
    if (!this.token) {
      this.stats.failed++;
      done({ chatId, ok: false, error: 'The Telegram bot token is not set on the box (TELEGRAM_BOT_TOKEN).', at: this.now() });
      return;
    }
    if (this.queue.length >= this.maxQueue) {
      this.stats.failed++;
      done({ chatId, ok: false, error: 'Too many messages are waiting; this one was dropped.', at: this.now() });
      return;
    }
    this.queue.push({ chatId, text, done, attempts: 0, notBefore: 0 });
    void this.run();
  }

  /** What Telegram knows of a chat, without sending anything: the way to check an id before using it. */
  async getChat(chatId: string): Promise<ChatInfo> {
    if (this.isDryRun(chatId)) return { ok: true, dryRun: true, title: 'Test chat (dry run: nothing is sent)', type: 'test' };
    if (!this.token) return { ok: false, error: 'The Telegram bot token is not set on the box (TELEGRAM_BOT_TOKEN).' };
    try {
      const res = await this.ask('getChat', { chat_id: chatId });
      if (res.body?.ok) {
        const chat = res.body.result ?? {};
        const title = chat.title ?? ([chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.username || '');
        return { ok: true, title, type: chat.type };
      }
      return { ok: false, error: this.describe(res) };
    } catch (err) {
      return { ok: false, error: this.redact(`Telegram could not be reached: ${errorText(err)}`) };
    }
  }

  /** The bot's own name, to tell the user which bot to add to a group. */
  async getMe(): Promise<{ ok: boolean; username?: string; error?: string }> {
    if (!this.token) return { ok: false, error: 'no token' };
    try {
      const res = await this.ask('getMe', {});
      if (res.body?.ok) return { ok: true, username: res.body.result?.username };
      return { ok: false, error: this.describe(res) };
    } catch (err) {
      return { ok: false, error: this.redact(errorText(err)) };
    }
  }

  private describe(res: { status: number; body: any }): string {
    const text = typeof res.body?.description === 'string' ? res.body.description : `HTTP ${res.status}`;
    return this.redact(text);
  }

  /** A question to the API (nothing is sent to a chat): asked once more when the network failed, not when Telegram refused. */
  private async ask(method: string, payload: unknown): Promise<{ status: number; body: any }> {
    try {
      return await this.call(method, payload);
    } catch {
      await this.sleep(1000);
      return this.call(method, payload);
    }
  }

  private async call(method: string, payload: unknown): Promise<{ status: number; body: any }> {
    const res = await this.fetchImpl(`${API}/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    let body: any = null;
    try {
      body = await res.json();
    } catch {
      /* not JSON: a proxy or gateway error page */
    }
    return { status: res.status, body };
  }

  private async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length > 0) {
        const now = this.now();
        // The first job that may go now; a job waiting for its retry does not hold the others back.
        let index = this.queue.findIndex((j) => j.notBefore <= now);
        const gate = Math.max(this.nextAt, index < 0 ? Math.min(...this.queue.map((j) => j.notBefore)) : 0);
        if (gate > now) {
          await this.sleep(gate - now);
          continue;
        }
        if (index < 0) index = 0;
        const job = this.queue.splice(index, 1)[0];
        this.nextAt = this.now() + this.minGapMs;
        await this.attempt(job);
      }
    } finally {
      this.running = false;
    }
  }

  private async attempt(job: Job): Promise<void> {
    job.attempts++;
    let res: { status: number; body: any } | null = null;
    let failure = '';
    try {
      res = await this.call('sendMessage', { chat_id: job.chatId, text: job.text, link_preview_options: { is_disabled: true } });
    } catch (err) {
      failure = this.redact(errorText(err));
    }
    const at = this.now();
    if (res?.body?.ok) {
      this.stats.sent++;
      const messageId = res.body.result?.message_id;
      this.log(`telegram sent chat=${job.chatId} message_id=${messageId} attempts=${job.attempts}`);
      job.done({ chatId: job.chatId, ok: true, messageId, at });
      return;
    }
    const retryAfter = Number(res?.body?.parameters?.retry_after);
    const flood = res?.status === 429 || retryAfter > 0;
    const transient = !res || res.status >= 500 || flood;
    if (transient && job.attempts < this.maxAttempts) {
      const wait = flood ? Math.max(1, isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 5) * 1000 : Math.min(300_000, 2000 * 2 ** (job.attempts - 1));
      this.stats.retries++;
      this.log(`telegram retry chat=${job.chatId} in ${Math.round(wait / 1000)}s attempt=${job.attempts} reason=${res ? this.describe(res) : failure}`);
      job.notBefore = at + wait;
      // Flood control is the bot's, not the chat's: everything waits.
      if (flood) this.nextAt = Math.max(this.nextAt, at + wait);
      this.queue.unshift(job);
      return;
    }
    this.stats.failed++;
    const error = res ? this.describe(res) : `Telegram could not be reached: ${failure}`;
    this.log(`telegram failed chat=${job.chatId} attempts=${job.attempts} error=${error}`);
    job.done({ chatId: job.chatId, ok: false, error, at });
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    const code = cause && typeof cause === 'object' && 'code' in cause ? ` (${String((cause as { code: unknown }).code)})` : '';
    return `${err.name === 'TimeoutError' ? 'timeout' : err.message}${code}`;
  }
  return String(err);
}

/** Reads `TELEGRAM_BOT_TOKEN=` from an env file; null when the file or the line is missing. */
export function readEnvValue(fileText: string, key: string): string | null {
  for (const raw of fileText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m || m[1] !== key) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    return value || null;
  }
  return null;
}