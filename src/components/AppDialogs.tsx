/** The app's own small dialogs: add the symbol to a watchlist, type an interval, reset the saved settings. */
import React from 'react';
import { Modal, toast } from './ui';
import { listSymbols, useWatchlists, Watchlists } from '../services/watchlists';
import { describeSymbol } from '../services/symbolMeta';
import { isIntervalSupported } from '../services/marketIntervals';
import { sourceLabel, sourceOf } from '../services/symbolIds';
import { Prefs } from '../services/prefs';
import { intervalDef, parseTypedInterval } from '../lib/intervals';

/** Ctrl / ⌘ + Alt + W, TradingView's "Add symbol to watchlist…": the lists to choose from; a click adds the symbol. */
export const AddToWatchlistModal: React.FC<{ symbol: string; onClose: () => void }> = ({ symbol, onClose }) => {
  const state = useWatchlists();
  const ticker = describeSymbol(symbol).ticker;
  return (
    <Modal title={`Add ${ticker} to watchlist`} onClose={onClose} width={360} testId="add-to-watchlist-dialog">
      <div className="max-h-[50vh] overflow-y-auto pb-3">
        {state.lists.map((list) => {
          const has = listSymbols(list).includes(symbol);
          return (
            <button
              key={list.id}
              type="button"
              className="flex h-10 w-full items-center gap-3 px-5 text-left text-[14px] text-tv-text hover:bg-tv-hover disabled:text-tv-muted"
              disabled={has}
              data-testid="add-to-watchlist-row"
              data-list={list.id}
              onClick={() => {
                Watchlists.addSymbol(symbol, { listId: list.id });
                toast(`${ticker} added to ${list.name}.`);
                onClose();
              }}
            >
              <span className="min-w-0 flex-1 truncate">{list.name}</span>
              <span className="text-[12px] text-tv-muted">{has ? 'Added' : `${listSymbols(list).length} symbols`}</span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
};

/**
 * The dialog a typed digit opens: an interval in TradingView's writing ("15", "4h", "1D"). Enter loads it when the
 * symbol's source has it.
 */
export const IntervalDialog: React.FC<{
  text: string;
  symbol: string;
  onText: (text: string) => void;
  onPick: (interval: string) => void;
  onClose: () => void;
}> = ({ text, symbol, onText, onPick, onClose }) => {
  const typed = parseTypedInterval(text);
  const ok = !!typed && isIntervalSupported(symbol, typed);
  return (
    <Modal title="Change interval" onClose={onClose} width={300} testId="interval-dialog">
      <form
        className="flex flex-col gap-2 px-5 pb-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (!typed || !ok) return;
          onClose();
          onPick(typed);
        }}
      >
        <input
          autoFocus
          className="tv-input text-center !text-[16px] uppercase"
          value={text}
          maxLength={6}
          spellCheck={false}
          autoComplete="off"
          data-testid="interval-input"
          onChange={(e) => onText(e.target.value)}
          onFocus={(e) => {
            const end = e.target.value.length;
            e.target.setSelectionRange(end, end);
          }}
        />
        <div className="text-center text-[13px] text-tv-muted" data-testid="interval-input-hint">
          {typed
            ? ok
              ? intervalDef(typed).label
              : `${sourceLabel(sourceOf(symbol))} has no ${intervalDef(typed).label} data`
            : 'Not applicable'}
        </div>
      </form>
    </Modal>
  );
};

/** "Reset saved settings?": clears what is saved under the code, here and on its other devices, and loads the page anew. */
export const ResetDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <Modal
    title="Reset saved settings?"
    onClose={onClose}
    width={420}
    testId="reset-dialog"
    footer={
      <>
        <span className="flex-1" />
        <button type="button" className="tv-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="tv-primary"
          onClick={() => {
            Prefs.resetAll();
            window.location.reload();
          }}
        >
          Reset
        </button>
      </>
    }
  >
    <p className="px-5 pb-2 text-[14px] leading-relaxed text-tv-dim">
      This clears the layouts, indicators, chart settings, watchlists and drawings saved under your code, in this browser and on every device signed in with it, then reloads the page. Alerts
      and the code itself stay.
    </p>
  </Modal>
);
