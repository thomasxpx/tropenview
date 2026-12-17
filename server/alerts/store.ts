/**
 * The alerts file: `~/.local/share/openview/alerts.json`.
 *
 * Written whole each time: to a temporary file beside it, flushed to disk, then renamed over the old one, so a
 * crash or a power cut leaves either the old file or the new one, never half of one.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AlertLogEntry, AlertRecord } from '../../src/shared/alerts.ts';

export interface Saved {
  version: 1;
  savedAt: number;
  alerts: AlertRecord[];
  log: AlertLogEntry[];
}

export function loadStore(file: string, log: (line: string) => void): Saved | null {
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data || !Array.isArray(data.alerts)) throw new Error('no alerts list in it');
    return { version: 1, savedAt: Number(data.savedAt) || 0, alerts: data.alerts, log: Array.isArray(data.log) ? data.log : [] };
  } catch (err) {
    // Keep the unreadable file for a look, start empty.
    const aside = `${file}.unreadable-${Date.now()}`;
    try {
      renameSync(file, aside);
    } catch {
      /* leave it */
    }
    log(`store: ${file} could not be read (${err instanceof Error ? err.message : String(err)}); moved to ${aside}`);
    return null;
  }
}

export function saveStore(file: string, data: Saved): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, JSON.stringify(data, null, 1));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}
