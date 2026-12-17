import React, { useEffect, useRef, useState } from 'react';
import { RANGE_PRESETS } from '../lib/intervals';
import { zoneClock, zoneMenu } from '../lib/timezones';
import { MenuItem, Modal, Popover } from './ui';
import { TvIcon } from '../tv/Icon';

/** Bar under the chart, as on TradingView: date ranges and "Go to" on the left, the clock with the time zone menu on the right. */

interface BottomBarProps {
  isMobile: boolean;
  onSelectRange: (presetId: string) => void;
  onGoTo: (time: number) => void;
  /** 'Etc/UTC', 'exchange' or an IANA zone. */
  timezone: string;
  onSelectTimezone: (zone: string) => void;
  /**
   * TradingView's session button: the sessions the chart's symbol can be shown in (none: no button), each with the
   * short name the button carries and the menu row's label.
   */
  sessions?: Array<{ id: string; short: string; label: string }>;
  session?: string;
  onSelectSession?: (id: string) => void;
  /** TradingView's %, log and auto buttons at the right end, for the active chart's price scale. */
  scale?: 'normal' | 'log' | 'percent' | 'indexed';
  onSelectScale?: (scale: 'normal' | 'log' | 'percent') => void;
  autoScale?: boolean;
  onToggleAuto?: () => void;
}

const Clock: React.FC<{ zone: string }> = ({ zone }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="tabular-nums" data-testid="clock">
      {zoneClock(zone, now)}
    </span>
  );
};

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export const BottomBar: React.FC<BottomBarProps> = ({ isMobile, onSelectRange, onGoTo, timezone, onSelectTimezone, sessions, session, onSelectSession, scale, onSelectScale, autoScale, onToggleAuto }) => {
  const [tzOpen, setTzOpen] = useState(false);
  const [sessionOpen, setSessionOpen] = useState(false);
  const sessionRef = useRef<HTMLButtonElement | null>(null);
  const activeSession = sessions?.find((x) => x.id === session) ?? sessions?.[0];
  const [rangeOpen, setRangeOpen] = useState(false);
  const [goTo, setGoTo] = useState<{ date: string; time: string } | null>(null);
  const tzRef = useRef<HTMLButtonElement | null>(null);
  const rangeRef = useRef<HTMLButtonElement | null>(null);
  const zones = tzOpen ? zoneMenu(Date.now()) : [];

  const openGoTo = () => {
    const d = new Date();
    setGoTo({ date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, time: '00:00' });
  };
  // Alt + G ("Go to date"); the app's key handler sends the event.
  useEffect(() => {
    window.addEventListener('openview:go-to', openGoTo);
    return () => window.removeEventListener('openview:go-to', openGoTo);
  }, []);

  return (
    <div className="flex h-[39px] flex-none items-center justify-between border-t border-tv-line bg-tv-bg text-[14px] text-tv-dim" data-testid="bottom-bar">
      <div className="flex h-full min-w-0 items-center pl-2">
        {isMobile ? (
          <button ref={rangeRef} type="button" className="tv-btn" data-testid="range-menu-button" onClick={() => setRangeOpen((o) => !o)}>
            Date Range
            <TvIcon name="rangeCaret" size={11} className="ml-1" />
          </button>
        ) : (
          RANGE_PRESETS.map((r, i) => (
            <button
              key={r.id}
              type="button"
              className="tv-btn"
              data-tip={r.title}
              data-tip-side={i < 2 ? 'top-start' : 'top'}
              data-testid="range-button"
              data-range={r.id}
              onClick={() => onSelectRange(r.id)}
            >
              {r.label}
            </button>
          ))
        )}
        <span className="tv-sep" aria-hidden="true" />
        <button type="button" className="tv-btn !px-0" data-tip="Go to" data-tip-side="top" aria-label="Go to" data-testid="goto-button" onClick={openGoTo}>
          <TvIcon name="goTo" size={28} />
        </button>
      </div>
      <div className="flex h-full flex-none items-center pr-1">
        <button
          ref={tzRef}
          type="button"
          className="tv-btn"
          data-tip="Timezone"
          data-tip-side="top-end"
          aria-label="Timezone"
          data-testid="timezone-button"
          onClick={() => setTzOpen((o) => !o)}
        >
          <Clock zone={timezone} />
        </button>
        {activeSession && sessions && sessions.length > 1 && (
          <button
            ref={sessionRef}
            type="button"
            className="tv-btn"
            data-tip="Session"
            data-tip-side="top-end"
            aria-label="Session"
            data-testid="session-button"
            data-session={activeSession.id}
            onClick={() => setSessionOpen((o) => !o)}
          >
            {activeSession.short}
          </button>
        )}
        {onSelectScale && (
          <>
            {/* TradingView: a divider, then "%" (Toggle percentage), "log" (Toggle log scale) and "auto" (Toggle auto scale). */}
            <span className="mx-[4px] h-[22px] w-px flex-none bg-tv-line" aria-hidden />
            <button
              type="button"
              className={`tv-btn ${scale === 'percent' ? '!text-tv-accent' : ''}`}
              data-tip="Toggle percentage"
              data-tip-side="top-end"
              aria-label="Toggle percentage"
              aria-pressed={scale === 'percent'}
              data-testid="bottom-scale-percent"
              onClick={() => onSelectScale(scale === 'percent' ? 'normal' : 'percent')}
            >
              %
            </button>
            <button
              type="button"
              className={`tv-btn ${scale === 'log' ? '!text-tv-accent' : ''}`}
              data-tip="Toggle log scale"
              data-tip-side="top-end"
              aria-label="Toggle log scale"
              aria-pressed={scale === 'log'}
              data-testid="bottom-scale-log"
              onClick={() => onSelectScale(scale === 'log' ? 'normal' : 'log')}
            >
              log
            </button>
            <button
              type="button"
              className={`tv-btn ${autoScale ? '!text-tv-accent' : ''}`}
              data-tip="Toggle auto scale"
              data-tip-side="top-end"
              aria-label="Toggle auto scale"
              aria-pressed={!!autoScale}
              data-testid="bottom-scale-auto"
              onClick={() => onToggleAuto?.()}
            >
              auto
            </button>
          </>
        )}
      </div>
      <Popover open={sessionOpen && !!sessions} onClose={() => setSessionOpen(false)} anchor={sessionRef.current} side="top" minWidth={200} testId="session-menu">
        {(sessions ?? []).map((x) => (
          <MenuItem
            key={x.id}
            label={x.label}
            active={x.id === activeSession?.id}
            testId="session-option"
            onClick={() => {
              setSessionOpen(false);
              onSelectSession?.(x.id);
            }}
          />
        ))}
      </Popover>

      <Popover open={rangeOpen} onClose={() => setRangeOpen(false)} anchor={rangeRef.current} side="top" minWidth={260} testId="range-menu">
        {RANGE_PRESETS.map((r) => (
          <MenuItem
            key={r.id}
            label={r.title}
            testId="range-button"
            onClick={() => {
              setRangeOpen(false);
              onSelectRange(r.id);
            }}
          />
        ))}
      </Popover>

      {/* ref/tv/styles/24: the list starts at the button's left edge and ends at the top of the bottom toolbar. */}
      <Popover open={tzOpen} onClose={() => setTzOpen(false)} anchor={tzRef.current} side="top" offset={5} width={256} testId="timezone-menu">
        <div>
          {zones.map((z) => (
            <React.Fragment key={z.id}>
              <MenuItem
                label={z.label}
                checked={z.id === timezone}
                testId="timezone-item"
                onClick={() => {
                  setTzOpen(false);
                  onSelectTimezone(z.id);
                }}
              />
            </React.Fragment>
          ))}
        </div>
      </Popover>

      {goTo && (
        <Modal
          title="Go to"
          onClose={() => setGoTo(null)}
          width={380}
          testId="goto-dialog"
          footer={
            <>
              <span className="flex-1" />
              <button type="button" className="tv-secondary" onClick={() => setGoTo(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="tv-primary"
                data-testid="goto-submit"
                disabled={!goTo.date}
                onClick={() => {
                  const ts = Date.parse(`${goTo.date}T${goTo.time || '00:00'}:00Z`);
                  setGoTo(null);
                  if (Number.isFinite(ts)) onGoTo(ts);
                }}
              >
                Go to
              </button>
            </>
          }
        >
          <div className="flex gap-3 px-5 pb-2">
            <input
              type="date"
              className="tv-input [color-scheme:dark]"
              value={goTo.date}
              aria-label="Date"
              data-testid="goto-date"
              onChange={(e) => setGoTo((g) => (g ? { ...g, date: e.target.value } : g))}
            />
            <input
              type="time"
              className="tv-input !w-[130px] flex-none [color-scheme:dark]"
              value={goTo.time}
              aria-label="Time (UTC)"
              onChange={(e) => setGoTo((g) => (g ? { ...g, time: e.target.value } : g))}
            />
          </div>
        </Modal>
      )}
    </div>
  );
};
