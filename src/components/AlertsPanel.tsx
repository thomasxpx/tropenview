import React, { useRef, useState } from 'react';
import { Alerts, useAlerts } from '../services/alerts';
import { formatDateTime } from '../lib/format';
import { intervalDef } from '../lib/intervals';
import { alertDescription, formatAlertNumber, type AlertDelivery, type AlertRecord } from '../shared/alerts.ts';
import { MenuItem, MenuSeparator, Modal, Popover, SourceBadge, SymbolLogo, cx, toast } from './ui';
import { IconClose, IconMore, IconPause, IconPencil, IconPlus, IconRestart, IconTrashSmall } from './icons';

/**
 * TradingView's Alerts widget: the "Alerts" list (active first, each with its status, pause / restart, edit and
 * delete) and the "Log" of triggers. Both come from the service on the box over its event stream; the rows also
 * say what Telegram answered for the last trigger.
 */

interface AlertsPanelProps {
  onCreateAlert: () => void;
  onEditAlert: (alert: AlertRecord) => void;
  onSelectSymbol: (symbol: string) => void;
  onClose: () => void;
}

/** TradingView's status words (alerts widget strings). */
function alertStatusText(alert: Pick<AlertRecord, 'status' | 'stopReason'>): string {
  if (alert.status === 'active') return 'Active';
  switch (alert.stopReason) {
    case 'triggered':
      return 'Triggered';
    case 'expired':
      return 'Expired';
    case 'frequent':
      return 'Triggered too often';
    default:
      return 'Stopped manually';
  }
}

const STATUS_COLOR: Record<string, string> = {
  Active: 'text-tv-up',
  Triggered: 'text-[#f7a600]',
  'Triggered too often': 'text-tv-down',
};

const Deliveries: React.FC<{ list: AlertDelivery[] }> = ({ list }) => {
  if (list.length === 0) return null;
  return (
    <div className="mt-0.5 flex flex-col gap-0.5" data-testid="alert-deliveries">
      {list.map((d) => (
        <div
          key={d.chatId}
          className={cx('break-words text-[11px] leading-snug', d.ok === false ? 'text-tv-down' : 'text-tv-muted')}
          data-testid="alert-delivery"
          data-chat-id={d.chatId}
          data-ok={d.ok === null ? 'pending' : String(d.ok)}
        >
          Telegram {d.chatId}: {d.ok === null ? 'sending…' : d.ok ? (d.dryRun ? 'dry run, nothing sent' : 'sent') : (d.error ?? 'failed')}
        </div>
      ))}
    </div>
  );
};

const say = (result: { ok: boolean; error?: string }): void => {
  if (!result.ok) toast(result.error ?? 'The alerts service refused this.', 'error');
};

export const AlertsPanel: React.FC<AlertsPanelProps> = ({ onCreateAlert, onEditAlert, onSelectSymbol, onClose }) => {
  const { status, alerts, log, unavailable } = useAlerts();
  const [tab, setTab] = useState<'alerts' | 'log'>('alerts');
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: 'delete'; alert: AlertRecord } | { kind: 'inactive' } | { kind: 'all' } | { kind: 'log' } | null>(null);
  const menuRef = useRef<HTMLButtonElement | null>(null);

  // TradingView's default order, "Date created (newest first)", with the active ones on top.
  const sorted = [...alerts].sort((a, b) => Number(a.status !== 'active') - Number(b.status !== 'active') || b.createdAt - a.createdAt);
  const active = alerts.filter((a) => a.status === 'active');
  const inactive = alerts.filter((a) => a.status !== 'active');

  const each = async (list: AlertRecord[], action: (id: string) => Promise<{ ok: boolean; error?: string }>) => {
    for (const a of list) {
      const result = await action(a.id);
      if (!result.ok) {
        say(result);
        return;
      }
    }
  };

  const confirmText =
    confirm?.kind === 'delete'
      ? { title: 'Delete this alert?', body: `Doing this will permanently delete your "${confirm.alert.name || alertDescription(confirm.alert)}" alert.`, go: 'Delete' }
      : confirm?.kind === 'inactive'
        ? { title: 'Delete inactive alerts?', body: 'Doing this will permanently delete your inactive alerts.', go: 'Delete' }
        : confirm?.kind === 'all'
          ? { title: 'Delete all alerts?', body: 'Doing this will permanently delete all your alerts.', go: 'Delete' }
          : { title: 'Clear alerts log?', body: 'Doing this will permanently delete all alert records from your log.', go: 'Clear' };

  const runConfirm = async () => {
    const what = confirm;
    setConfirm(null);
    if (!what) return;
    if (what.kind === 'delete') say(await Alerts.remove(what.alert.id));
    else if (what.kind === 'inactive') await each(inactive, Alerts.remove);
    else if (what.kind === 'all') await each(alerts, Alerts.remove);
    else say(await Alerts.clearLog());
  };

  return (
    <>
      <div className="flex h-[44px] flex-none items-center justify-between pl-3 pr-1.5">
        <span className="text-[15px] font-semibold text-tv-text">Alerts</span>
        <div className="flex items-center">
          <button type="button" className="tv-icon-btn" data-tip="Create alert" data-tip-side="bottom-end" aria-label="Create alert" data-testid="alerts-create" onClick={onCreateAlert}>
            <IconPlus />
          </button>
          <button
            ref={menuRef}
            type="button"
            className="tv-icon-btn"
            data-tip="Options"
            data-tip-side="bottom-end"
            aria-label="Options"
            aria-haspopup="menu"
            data-testid="alerts-menu-button"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <IconMore />
          </button>
          <button type="button" className="tv-icon-btn md:hidden" aria-label="Close" data-testid="alerts-close" onClick={onClose}>
            <IconClose size={20} />
          </button>
        </div>
        <Popover open={menuOpen} onClose={() => setMenuOpen(false)} anchor={menuRef.current} minWidth={220} testId="alerts-menu">
          <MenuItem label="Create alert" testId="alerts-menu-create" onClick={() => { setMenuOpen(false); onCreateAlert(); }} />
          <MenuSeparator />
          <MenuItem label="Pause all" disabled={active.length === 0} testId="alerts-menu-pause-all" onClick={() => { setMenuOpen(false); void each(active, Alerts.stop); }} />
          <MenuItem label="Restart all inactive" disabled={inactive.length === 0} testId="alerts-menu-restart-all" onClick={() => { setMenuOpen(false); void each(inactive, Alerts.restart); }} />
          <MenuItem label="Delete all inactive" disabled={inactive.length === 0} testId="alerts-menu-delete-inactive" onClick={() => { setMenuOpen(false); setConfirm({ kind: 'inactive' }); }} />
          <MenuItem label="Delete all alerts" disabled={alerts.length === 0} testId="alerts-menu-delete-all" onClick={() => { setMenuOpen(false); setConfirm({ kind: 'all' }); }} />
          <MenuSeparator />
          <MenuItem label="Clear log" disabled={log.length === 0} testId="alerts-menu-clear-log" onClick={() => { setMenuOpen(false); setConfirm({ kind: 'log' }); }} />
        </Popover>
      </div>

      <div className="flex h-[38px] flex-none items-stretch gap-4 border-b border-tv-line px-3" role="tablist">
        {(['alerts', 'log'] as const).map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            data-testid={`alerts-tab-${id}`}
            onClick={() => setTab(id)}
            className={cx('-mb-px border-b-2 px-0.5 text-[14px]', tab === id ? 'border-tv-white text-tv-text' : 'border-transparent text-tv-muted hover:text-tv-dim')}
          >
            {id === 'alerts' ? 'Alerts' : 'Log'}
            {id === 'alerts' && alerts.length > 0 && <span className="ml-1.5 text-[12px] text-tv-muted">{alerts.length}</span>}
          </button>
        ))}
      </div>

      {status === 'offline' && (
        <div className="flex-none border-b border-tv-line px-3 py-2.5 text-[12px] leading-snug text-tv-muted" data-testid="alerts-offline">
          <div className="font-semibold text-[#f7a600]">Connection issue</div>
          Can&apos;t show your alert info: the alerts service on the box does not answer. Try refreshing to reconnect.
          <div className="mt-1.5">
            <button type="button" className="text-tv-accent hover:underline" data-testid="alerts-refresh" onClick={() => Alerts.refresh()}>
              Refresh now
            </button>
          </div>
        </div>
      )}

      {tab === 'alerts' && (
        <div className="min-h-0 flex-1 overflow-y-auto" data-testid="alerts-list" data-status={status}>
          {sorted.length === 0 && status !== 'offline' && (
            <div className="px-4 py-6 text-center text-[13px] leading-relaxed text-tv-muted" data-testid="alerts-empty">
              {status === 'connecting' ? 'Loading alerts…' : 'Alerts notify you instantly when your conditions are met. Create one to get started.'}
              {status === 'online' && (
                <div className="mt-3">
                  <button type="button" className="tv-secondary" onClick={onCreateAlert}>
                    Create alert
                  </button>
                </div>
              )}
            </div>
          )}
          {sorted.map((alert) => {
            const text = alertStatusText(alert);
            const isActive = alert.status === 'active';
            const why = unavailable[alert.symbol];
            return (
              <div
                key={alert.id}
                className="group relative flex cursor-pointer gap-2.5 border-b border-tv-line px-3 py-2 hover:bg-tv-hover"
                data-testid="alert-row"
                data-id={alert.id}
                data-status={isActive ? 'active' : (alert.stopReason ?? 'stopped')}
                onClick={() => onSelectSymbol(alert.symbol)}
                onDoubleClick={() => onEditAlert(alert)}
              >
                <SymbolLogo symbol={alert.symbol} size={24} className="mt-0.5 flex-none" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-semibold text-tv-text" data-testid="alert-row-title">
                    {alert.name || alertDescription(alert)}
                  </div>
                  <div className="flex items-center gap-1.5 text-[12px] text-tv-dim">
                    <span className="truncate">
                      {alert.ticker}, {intervalDef(alert.interval).short}
                    </span>
                    <SourceBadge symbol={alert.symbol} />
                  </div>
                  <div className="text-[11px] leading-snug">
                    <span className={cx(STATUS_COLOR[text] ?? 'text-tv-muted')} data-testid="alert-row-status">
                      {text}
                    </span>
                    {alert.lastFiredAt !== null && (
                      <span className="text-tv-muted">
                        {' · '}Last triggered: {formatDateTime(alert.lastFiredAt)}
                        {alert.lastFiredPrice !== null && ` at ${formatAlertNumber(alert.lastFiredPrice, alert.precision)}`}
                      </span>
                    )}
                    {alert.lastFiredAt === null && <span className="text-tv-muted"> · Created: {formatDateTime(alert.createdAt)}</span>}
                    {isActive && alert.expiresAt !== null && <span className="text-tv-muted"> · Expires {formatDateTime(alert.expiresAt)}</span>}
                  </div>
                  {why && isActive && (
                    <div className="text-[11px] leading-snug text-tv-down" data-testid="alert-row-unavailable">
                      {why}
                    </div>
                  )}
                  <Deliveries list={alert.deliveries} />
                </div>
                <div
                  className="absolute right-1.5 top-1.5 flex items-center rounded-md bg-tv-hover opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-md:static max-md:bg-transparent max-md:opacity-100"
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  {isActive ? (
                    <button type="button" className="tv-icon-btn" aria-label="Pause" data-tip="Pause" data-testid="alert-row-stop" onClick={async () => say(await Alerts.stop(alert.id))}>
                      <IconPause />
                    </button>
                  ) : (
                    <button type="button" className="tv-icon-btn" aria-label="Restart" data-tip="Restart" data-testid="alert-row-restart" onClick={async () => say(await Alerts.restart(alert.id))}>
                      <IconRestart />
                    </button>
                  )}
                  <button type="button" className="tv-icon-btn" aria-label="Edit" data-tip="Edit" data-testid="alert-row-edit" onClick={() => onEditAlert(alert)}>
                    <IconPencil />
                  </button>
                  <button type="button" className="tv-icon-btn" aria-label="Delete" data-tip="Delete" data-testid="alert-row-delete" onClick={() => setConfirm({ kind: 'delete', alert })}>
                    <IconTrashSmall />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {tab === 'log' && (
        <div className="min-h-0 flex-1 overflow-y-auto" data-testid="alerts-log">
          {log.length === 0 && (
            <div className="px-4 py-6 text-center text-[13px] leading-relaxed text-tv-muted" data-testid="alerts-log-empty">
              No alerts triggered yet! You will see a list here when they do.
            </div>
          )}
          {log.map((entry) => (
            <div
              key={entry.id}
              className="flex cursor-pointer gap-2.5 border-b border-tv-line px-3 py-2 hover:bg-tv-hover"
              data-testid="alert-log-row"
              data-alert-id={entry.alertId}
              onClick={() => onSelectSymbol(entry.symbol)}
            >
              <SymbolLogo symbol={entry.symbol} size={24} className="mt-0.5 flex-none" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-semibold text-tv-text">{entry.name || entry.description}</div>
                <div className="truncate text-[12px] tabular-nums text-tv-dim">
                  {entry.name ? `${entry.description} · ` : ''}
                  {entry.ticker} at {formatAlertNumber(entry.price, entry.precision)}
                </div>
                {entry.message && <div className="break-words text-[12px] leading-snug text-tv-dim">{entry.message}</div>}
                <div className="text-[11px] text-tv-muted">{formatDateTime(entry.time)}</div>
                <Deliveries list={entry.deliveries} />
              </div>
            </div>
          ))}
        </div>
      )}

      {confirm && (
        <Modal
          title={confirmText.title}
          onClose={() => setConfirm(null)}
          width={420}
          testId="alerts-confirm"
          footer={
            <>
              <span className="flex-1" />
              <button type="button" className="tv-secondary" onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button type="button" className="tv-primary tv-danger" data-testid="alerts-confirm-ok" onClick={() => void runConfirm()}>
                {confirmText.go}
              </button>
            </>
          }
        >
          <p className="px-5 pb-2 text-[14px] leading-relaxed text-tv-dim">{confirmText.body}</p>
        </Modal>
      )}
    </>
  );
};
