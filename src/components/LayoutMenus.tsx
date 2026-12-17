import React, { useEffect, useRef, useState } from 'react';
import { activeLayout, describeLayout, Layouts, useLayouts } from '../services/layouts';
import { chartRegistry } from '../services/chartRegistry';
import { describeSymbol } from '../services/symbolMeta';
import { formatDateTime } from '../lib/format';
import { cx, MenuItem, MenuLabel, MenuSeparator, Modal, Popover, Switch, toast } from './ui';
import { NameDialog } from './WatchlistDialogs';
import { TvIcon } from '../tv/Icon';
import { PanelIcon } from '../tv/PanelIcon';

/**
 * The layout name / Save button of the top toolbar, the "Manage layouts" menu next to it
 * (ref/tv 39) and its dialogs: rename, copy, create, and the list of saved layouts.
 */

type Dialog = { kind: 'rename' } | { kind: 'copy' } | { kind: 'create' } | { kind: 'open' } | { kind: 'unsaved'; then: () => void };

function downloadChartData(chartId: string): void {
  const chart = chartRegistry.get(chartId);
  const bars = chart?.getBars() ?? [];
  if (!chart || bars.length === 0) {
    toast('The chart has no data to download yet.', 'error');
    return;
  }
  const lines = ['time,open,high,low,close,volume'];
  for (const b of bars) lines.push(`${new Date(b.timestamp).toISOString()},${b.open},${b.high},${b.low},${b.close},${b.volume}`);
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${describeSymbol(chart.symbol).ticker}_${chart.interval}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(`${bars.length} bars saved to your downloads.`);
}

const LayoutsDialog: React.FC<{ onClose: () => void; onOpen: (id: string) => void; onCreate: () => void }> = ({ onClose, onOpen, onCreate }) => {
  const state = useLayouts();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const rows = [...state.layouts].filter((l) => !q || l.name.toLowerCase().includes(q)).sort((a, b) => b.savedAt - a.savedAt);
  return (
    <Modal title="Layouts" onClose={onClose} width={560} height={540} testId="layouts-dialog">
      <div className="relative flex-none border-y border-tv-line">
        <TvIcon name="searchSmall" size={28} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-tv-muted" />
        <input
          autoFocus
          type="text"
          placeholder="Search"
          value={query}
          spellCheck={false}
          autoComplete="off"
          data-testid="layouts-search"
          onChange={(e) => setQuery(e.target.value)}
          className="h-[44px] w-full bg-transparent pl-[52px] pr-4 text-[16px] text-tv-text outline-none placeholder:text-tv-faint focus:outline-none focus-visible:outline-none"
        />
      </div>
      <div className="flex h-[32px] flex-none items-center gap-3 px-5 text-[11px] uppercase tracking-[0.4px] text-tv-muted">
        <span className="min-w-0 flex-1">Layout name</span>
        <span className="w-[150px] flex-none text-right">Date modified</span>
        <span className="w-[28px] flex-none" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-1">
        {rows.length === 0 && <div className="px-5 py-8 text-center text-[14px] text-tv-muted">No layouts match your search.</div>}
        {rows.map((l) => {
          const current = l.id === state.activeId;
          return (
            <div
              key={l.id}
              role="button"
              tabIndex={0}
              data-testid="layouts-row"
              data-layout={l.id}
              data-name={l.name}
              data-current={current ? 'true' : undefined}
              onClick={() => (current ? onClose() : onOpen(l.id))}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (current) onClose();
                  else onOpen(l.id);
                }
              }}
              className={cx('group flex h-[52px] cursor-pointer items-center gap-3 px-5', current ? 'bg-tv-hover' : 'hover:bg-tv-hover')}
            >
              <span className="min-w-0 flex-1">
                <span className={cx('block truncate text-[14px] leading-[20px]', current ? 'font-semibold text-tv-text' : 'text-tv-dim')}>{l.name}</span>
                <span className="block truncate text-[12px] leading-[16px] text-tv-muted">{describeLayout(l)}</span>
              </span>
              <span className="w-[150px] flex-none text-right text-[12px] tabular-nums text-tv-muted">{l.savedAt ? formatDateTime(l.savedAt) : ''}</span>
              <span className="flex w-[28px] flex-none justify-end">
                {!current && (
                  <button
                    type="button"
                    aria-label={`Delete ${l.name}`}
                    data-testid="layouts-delete"
                    className="hidden h-[28px] w-[28px] items-center justify-center rounded-[4px] text-tv-muted hover:bg-tv-active hover:text-tv-text group-hover:flex"
                    onClick={(e) => {
                      e.stopPropagation();
                      Layouts.remove(l.id);
                    }}
                  >
                    <PanelIcon name="wl/remove" size={18} />
                  </button>
                )}
              </span>
            </div>
          );
        })}
      </div>
      <div className="flex flex-none items-center border-t border-tv-line px-5 py-3">
        <button type="button" className="tv-secondary" data-testid="layouts-create" onClick={onCreate}>
          Create new layout
        </button>
      </div>
    </Modal>
  );
};

export const LayoutControls: React.FC<{ chartId: string }> = ({ chartId }) => {
  const state = useLayouts();
  const layout = activeLayout(state);
  const [menu, setMenu] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const caretRef = useRef<HTMLButtonElement | null>(null);

  // "." opens the list of layouts (TradingView's "Dot" shortcut); the app's key handler sends this event.
  useEffect(() => {
    const open = () => setDialog({ kind: 'open' });
    window.addEventListener('openview:open-layouts', open);
    return () => window.removeEventListener('openview:open-layouts', open);
  }, []);

  const save = () => {
    Layouts.save();
    toast(`Layout "${layout.name}" saved.`);
  };
  /** Leaving the layout: without autosave, unsaved changes are offered for saving first. */
  const leave = (then: () => void) => {
    setDialog(null);
    if (!state.autosave && Layouts.hasUnsavedChanges()) setDialog({ kind: 'unsaved', then });
    else then();
  };
  const close = () => setMenu(false);

  return (
    <>
      <button
        type="button"
        className="tv-tb flex-col !items-center !justify-center !pl-[5px] !pr-[6px] leading-none max-md:hidden"
        style={{ minWidth: 65 }}
        data-tip={state.dirty ? 'Save the layout' : state.autosave ? 'The layout is saved automatically' : 'The layout is saved'}
        data-tip-side="bottom"
        aria-label="Save layout"
        data-testid="layout-save"
        onClick={save}
      >
        <span className="max-w-[140px] truncate text-[14px] leading-[18px]" data-testid="layout-name">
          {layout.name}
        </span>
        {state.dirty && (
          <span className="text-[11px] leading-[12px] text-tv-accent" data-testid="layout-dirty">
            Save
          </span>
        )}
      </button>
      <button
        ref={caretRef}
        type="button"
        className="tv-tb tv-tb-narrow max-md:hidden"
        aria-label="Manage layouts"
        data-tip="Manage layouts"
        data-tip-side="bottom"
        data-pressed={menu || undefined}
        data-testid="layout-manage"
        onClick={() => setMenu((m) => !m)}
      >
        <TvIcon name="caret16" size={11} />
      </button>

      <Popover open={menu} onClose={close} anchor={caretRef.current} align="end" minWidth={250} className="tv-menu-ctx" testId="layout-manage-menu">
        <MenuItem
          icon={<span />}
          label="Save layout"
          hint="Ctrl + S"
          testId="layout-menu-save"
          onClick={() => {
            close();
            save();
          }}
        />
        <div className="flex h-[32px] items-center justify-between pl-[34px] pr-[8px] text-[14px] text-tv-dim">
          <span>Autosave</span>
          <Switch checked={state.autosave} onChange={(on) => Layouts.setAutosave(on)} label="Autosave" testId="layout-autosave" />
        </div>
        <MenuItem icon={<PanelIcon name="list/copy" size={28} />} label="Make a copy…" testId="layout-menu-copy" onClick={() => { close(); setDialog({ kind: 'copy' }); }} />
        <MenuItem icon={<PanelIcon name="list/rename" size={28} />} label="Rename…" testId="layout-menu-rename" onClick={() => { close(); setDialog({ kind: 'rename' }); }} />
        <MenuItem
          icon={<PanelIcon name="layout/download" size={28} />}
          label="Download chart data…"
          testId="layout-menu-download"
          onClick={() => {
            close();
            downloadChartData(chartId);
          }}
        />
        <MenuSeparator />
        <MenuItem icon={<PanelIcon name="layout/create" size={28} />} label="Create new layout…" testId="layout-menu-create" onClick={() => { close(); setDialog({ kind: 'create' }); }} />
        <MenuSeparator />
        <MenuItem icon={<PanelIcon name="layout/open" size={28} />} label="Open layout…" hint="Dot" testId="layout-menu-open" onClick={() => { close(); setDialog({ kind: 'open' }); }} />
        {state.layouts.length > 1 && (
          <>
            <MenuSeparator />
            <MenuLabel>Recently used</MenuLabel>
            {[...state.layouts]
              .filter((l) => l.id !== state.activeId)
              .sort((a, b) => b.savedAt - a.savedAt)
              .slice(0, 5)
              .map((l) => (
                <MenuItem
                  key={l.id}
                  icon={<span />}
                  label={l.name}
                  testId="layout-menu-recent"
                  onClick={() => {
                    close();
                    leave(() => Layouts.open(l.id));
                  }}
                />
              ))}
          </>
        )}
      </Popover>

      {dialog?.kind === 'rename' && (
        <NameDialog title="Rename layout" initial={layout.name} action="Save" testId="layout-rename-dialog" onSubmit={(name) => Layouts.rename(layout.id, name)} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'copy' && (
        <NameDialog
          title="Make a copy"
          label="The copy becomes the layout on screen."
          initial={`${layout.name} copy`}
          action="Save"
          testId="layout-copy-dialog"
          onSubmit={(name) => {
            Layouts.copy(name);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'create' && (
        <NameDialog
          title="Create new layout"
          label="Starts from the default chart. The current layout stays in the list."
          initial=""
          action="Create"
          testId="layout-create-dialog"
          onSubmit={(name) => leave(() => Layouts.create(name))}
          onClose={() => setDialog((d) => (d?.kind === 'create' ? null : d))}
        />
      )}
      {dialog?.kind === 'open' && (
        <LayoutsDialog onClose={() => setDialog(null)} onOpen={(id) => leave(() => Layouts.open(id))} onCreate={() => setDialog({ kind: 'create' })} />
      )}
      {dialog?.kind === 'unsaved' && (
        <Modal
          title="Unsaved changes"
          onClose={() => setDialog(null)}
          width={420}
          testId="layout-unsaved-dialog"
          footer={
            <>
              <span className="flex-1" />
              <button type="button" className="tv-secondary" onClick={() => setDialog(null)}>
                Cancel
              </button>
              <button type="button" className="tv-secondary" data-testid="layout-unsaved-discard" onClick={dialog.then}>
                Don't save
              </button>
              <button
                type="button"
                className="tv-primary"
                data-testid="layout-unsaved-save"
                onClick={() => {
                  Layouts.save();
                  dialog.then();
                }}
              >
                Save
              </button>
            </>
          }
        >
          <p className="px-5 pb-1 text-[14px] leading-relaxed text-tv-dim">"{layout.name}" has changes that are not saved. Autosave is off for layouts.</p>
        </Modal>
      )}
    </>
  );
};
