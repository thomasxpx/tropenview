import React, { useMemo, useState } from 'react';
import { Modal, cx } from './ui';
import { isMacKeyboard } from '../lib/hotkeys';
import { SHORTCUT_SECTIONS, ShortcutRow } from '../tv/shortcutsDialog';

/**
 * TradingView's "Keyboard shortcuts" reference (Ctrl / ⌘ + /). The rows and key caps are its own, decoded from the
 * support-shortcuts-reference chunk; the geometry is its CSS: 72px section headers, 34px key caps with a 1px border,
 * 6px radius and a 2px shadow, rows 24px apart and 8px for a second binding of the same action.
 */
export const ShortcutsModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const sections = SHORTCUT_SECTIONS[isMacKeyboard ? 'mac' : 'win'];
  const [open, setOpen] = useState<Record<string, boolean>>({ chart: true });
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      sections.map((section) => ({
        ...section,
        rows: q ? section.rows.filter((row) => row.title.toLowerCase().includes(q) || row.keys.some((k) => (k.key ?? k.label ?? '').toLowerCase() === q)) : section.rows,
      })),
    [sections, q]
  );

  const row = (r: ShortcutRow, i: number, prev: ShortcutRow | undefined) => (
    <li
      key={`${r.title}-${i}`}
      className={cx('mx-4 flex min-h-[34px] flex-wrap items-center pl-[6px]', i === 0 ? 'mt-4' : r.continues && prev ? 'mt-2' : 'mt-6')}
      data-testid="shortcut-row"
      data-title={r.title}
    >
      {!r.continues && (
        <span className="my-[5px] ml-2 text-[16px] leading-6 text-tv-text" title={r.hint}>
          {r.title}
        </span>
      )}
      <span className="ml-auto flex min-h-[34px] items-center text-[14px]">
        {r.keys.map((part, k) =>
          part.key !== undefined ? (
            <kbd
              key={k}
              title={part.label}
              className={cx(
                'flex h-[34px] min-w-[34px] flex-none items-center justify-center whitespace-nowrap rounded-[6px] border border-[#464646] px-3 font-[inherit] text-tv-text shadow-[0_2px_0_#464646]',
                k === 0 ? 'ml-2' : 'ml-3'
              )}
            >
              {part.key}
            </kbd>
          ) : (
            <span key={k} className={cx('leading-[17px] text-tv-muted', k === 0 ? 'ml-2' : 'ml-3')}>
              {part.text}
            </span>
          )
        )}
      </span>
    </li>
  );

  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={580} tall testId="shortcuts-dialog">
      <div className="px-5 pb-3">
        <input
          autoFocus
          className="tv-input w-full"
          placeholder="Search"
          value={query}
          spellCheck={false}
          autoComplete="off"
          data-testid="shortcuts-search"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4" data-testid="shortcuts-list">
        {shown.map((section) => {
          const isOpen = !!q || !!open[section.id];
          if (q && section.rows.length === 0) return null;
          return (
            <section key={section.id} className="border-t border-tv-line" data-testid="shortcuts-section" data-section={section.id} data-open={isOpen || undefined}>
              <button
                type="button"
                className={cx('flex h-[72px] w-full items-center rounded-[6px] px-4 text-left text-[18px] leading-7 text-tv-text hover:bg-tv-hover', isOpen && 'bg-tv-hover')}
                aria-expanded={isOpen}
                data-testid="shortcuts-section-toggle"
                onClick={() => setOpen((o) => ({ ...o, [section.id]: !o[section.id] }))}
              >
                <span>{section.title}</span>
                <span className="ml-auto text-tv-muted" style={{ transform: isOpen ? 'rotate(180deg)' : undefined }}>
                  ▾
                </span>
              </button>
              {isOpen && <ul className="pb-8">{section.rows.map((r, i) => row(r, i, section.rows[i - 1]))}</ul>}
            </section>
          );
        })}
      </div>
    </Modal>
  );
};
