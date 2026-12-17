/** The watchlist's small dialogs: a name, a confirmation, and "Open list". */
import React, { useState } from 'react';
import { flaggedLists, listSymbols, useWatchlists, Watchlists } from '../services/watchlists';
import { cx, Modal } from './ui';
import { TvIcon } from '../tv/Icon';
import { PanelIcon } from '../tv/PanelIcon';
import { flagDef, FlagIcon } from './WatchlistFlags';

export const NameDialog: React.FC<{
  title: string;
  label?: string;
  initial: string;
  action: string;
  testId: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}> = ({ title, label, initial, action, testId, onSubmit, onClose }) => {
  const [value, setValue] = useState(initial);
  const ok = value.trim().length > 0;
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={400}
      testId={testId}
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="tv-secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form={`${testId}-form`} className="tv-primary" disabled={!ok} data-testid="name-dialog-ok">
            {action}
          </button>
        </>
      }
    >
      <form
        id={`${testId}-form`}
        className="flex flex-col gap-2 px-5 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          onSubmit(value.trim());
          onClose();
        }}
      >
        {label && <span className="text-[14px] text-tv-dim">{label}</span>}
        <input
          autoFocus
          className="tv-input w-full"
          value={value}
          maxLength={64}
          spellCheck={false}
          autoComplete="off"
          data-testid="name-dialog-input"
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
        />
      </form>
    </Modal>
  );
};

export const ConfirmDialog: React.FC<{ title: string; text: string; action: string; testId: string; danger?: boolean; onConfirm: () => void; onClose: () => void }> = ({
  title,
  text,
  action,
  testId,
  danger,
  onConfirm,
  onClose,
}) => (
  <Modal
    title={title}
    onClose={onClose}
    width={400}
    testId={testId}
    footer={
      <>
        <span className="flex-1" />
        <button type="button" className="tv-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className={danger ? 'tv-primary tv-danger' : 'tv-primary'}
          data-testid="confirm-ok"
          onClick={() => {
            onConfirm();
            onClose();
          }}
        >
          {action}
        </button>
      </>
    }
  >
    <p className="px-5 pb-1 text-[14px] leading-relaxed text-tv-dim">{text}</p>
  </Modal>
);

/** TradingView's "Make a copy" icon of the dialog rows (bundle 23751, module 756607). */
const CopyListIcon: React.FC = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
    <path
      fill="currentColor"
      d="M6.5 2C5.67157 2 5 2.67157 5 3.5V11.5C5 12.3284 5.67157 13 6.5 13H14.5C15.3284 13 16 12.3284 16 11.5V3.5C16 2.67157 15.3284 2 14.5 2H6.5ZM6 3.5C6 3.22386 6.22386 3 6.5 3H14.5C14.7761 3 15 3.22386 15 3.5V11.5C15 11.7761 14.7761 12 14.5 12H6.5C6.22386 12 6 11.7761 6 11.5V3.5ZM3 6.5C3 6.22386 3.22386 6 3.5 6H4V5H3.5C2.67157 5 2 5.67157 2 6.5V14.5C2 15.3284 2.67157 16 3.5 16H11.5C12.3284 16 13 15.3284 13 14.5V14H12V14.5C12 14.7761 11.7761 15 11.5 15H3.5C3.22386 15 3 14.7761 3 14.5V6.5Z"
    />
  </svg>
);

/**
 * "Open list…", TradingView's watchlists dialog (bundle `show-watchlists-dialog`, rows `w1dmEJn9`,
 * titles `fE7Oo5O3`): the flagged lists first, then the created lists by name; 41px titles with
 * "Symbols" over the counts, 32px rows, the open list on a light plate, copy and delete on the
 * hovered row. TradingView's favourites, sharing and hotlists have no counterpart here.
 */
export const OpenListDialog: React.FC<{ onClose: () => void; onCopy: (id: string) => void }> = ({ onClose, onCopy }) => {
  const state = useWatchlists();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const lists = state.lists.filter((l) => !q || l.name.toLowerCase().includes(q)).sort((a, b) => a.name.localeCompare(b.name));
  const flagged = flaggedLists(state).filter((l) => !q || l.name.toLowerCase().includes(q));
  const open = (id: string) => {
    Watchlists.setActive(id);
    onClose();
  };
  const title = (text: string, first: boolean) => (
    <div className="tv-wld-title">
      <span>{text}</span>
      {first && <span className="tv-wld-title-second">Symbols</span>}
    </div>
  );
  const row = (l: { id: string; name: string }, symbols: number, flag: string | null) => {
    const current = l.id === state.activeId;
    return (
      <div
        key={l.id}
        role="button"
        tabIndex={0}
        data-testid={flag ? 'watchlists-flag-row' : 'watchlists-row'}
        data-list={l.id}
        data-name={l.name}
        data-current={current ? 'true' : undefined}
        onClick={() => open(l.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') open(l.id);
        }}
        className="tv-wld-row"
      >
        <span className="tv-wld-plug" />
        {flag && (
          <span className="tv-wld-flag">
            <FlagIcon style={{ color: flagDef(flag)?.color }} />
          </span>
        )}
        <span className={cx('tv-wld-name', flag && 'tv-wld-name-flag')}>{l.name}</span>
        <span className="tv-wld-count" data-testid="watchlists-count">
          {symbols}
        </span>
        <span className="tv-wld-controls">
          <span />
          <button
            type="button"
            className="tv-wld-btn"
            aria-label="Make a copy"
            title="Make a copy"
            data-testid="watchlists-copy"
            onClick={(e) => {
              e.stopPropagation();
              onCopy(l.id);
            }}
          >
            <CopyListIcon />
          </button>
          {!flag && state.lists.length > 1 ? (
            <button
              type="button"
              className="tv-wld-btn"
              aria-label={`Delete ${l.name}`}
              title="Remove"
              data-testid="watchlists-delete"
              onClick={(e) => {
                e.stopPropagation();
                Watchlists.remove(l.id);
              }}
            >
              <PanelIcon name="wl/remove" size={18} />
            </button>
          ) : (
            <span />
          )}
        </span>
      </div>
    );
  };
  return (
    <Modal title="Watchlists" onClose={onClose} width={480} height={638} testId="watchlists-dialog">
      <div className="relative flex-none border-y border-tv-line">
        <TvIcon name="searchSmall" size={28} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-tv-muted" />
        <input
          autoFocus
          type="text"
          placeholder="Search lists"
          value={query}
          spellCheck={false}
          autoComplete="off"
          data-testid="watchlists-search"
          onChange={(e) => setQuery(e.target.value)}
          className="h-[44px] w-full bg-transparent pl-[52px] pr-4 text-[16px] text-tv-text outline-none placeholder:text-tv-faint focus:outline-none focus-visible:outline-none"
        />
      </div>
      <div className="tv-wld-list" data-testid="watchlists-list">
        {lists.length === 0 && flagged.length === 0 && (
          <div className="px-10 pb-[60px] pt-6 text-center text-[14px] text-tv-muted" data-testid="watchlists-empty">
            No watchlists matched your criteria
          </div>
        )}
        {flagged.length > 0 && (
          <>
            {title('Flagged lists', true)}
            {flagged.map((l) => row(l, listSymbols(l).length, l.flag ?? null))}
          </>
        )}
        {lists.length > 0 && (
          <>
            {title('Created lists', flagged.length === 0)}
            {lists.map((l) => row(l, listSymbols(l).length, null))}
          </>
        )}
      </div>
    </Modal>
  );
};
