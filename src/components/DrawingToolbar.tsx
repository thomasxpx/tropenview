import React, { useEffect, useRef, useState } from 'react';
import { cx, MenuSeparator, Popover, toast, useMediaQuery } from './ui';
import { TvIcon } from '../tv/Icon';
import { ToolIcon } from '../tv/toolIcons';
import { useDrawingCount } from '../chart/drawings/hub';
import { drawingPrefs, useDrawingPrefs } from '../chart/drawings/prefs';
import { CURSORS, EMOJI_SECTIONS, TOOL_GROUPS, ToolEntry, ToolGroup } from '../chart/drawings/types';

/**
 * TradingView's left toolbar: the cursor button, one button per tool group
 * (each with its flyout: ref/tv/auth 25-32 and flyout-items.json), measure and
 * zoom, the magnet / stay in drawing mode / lock / hide toggles with their
 * dropdowns (33-35), and the remove menu (36).
 */

interface DrawingToolbarProps {
  /** The focused chart: its drawings are counted and removed. */
  chartId: string;
  /** Active tool id ("emoji:<char>" for an icon, "frvp" for the fixed range volume profile), or null for the cursor. */
  activeTool: string | null;
  onSelectTool: (tool: string | null) => void;
  onClearDrawings: () => void;
  indicatorCount: number;
  indicatorsHidden: boolean;
  onToggleIndicatorsHidden: () => void;
  onRemoveIndicators: () => void;
  onZoomIn: () => void;
}

interface RailButtonProps {
  label: string;
  active?: boolean;
  on?: boolean;
  pressed?: boolean;
  testId?: string;
  tool?: string;
  onClick: () => void;
  onArrow?: () => void;
  arrowOpen?: boolean;
  arrowLabel?: string;
  arrowTestId?: string;
  group?: string;
  children: React.ReactNode;
}

const RailButton = React.forwardRef<HTMLDivElement, RailButtonProps>(
  ({ label, active, on, pressed, testId, tool, onClick, onArrow, arrowOpen, arrowLabel, arrowTestId, group, children }, ref) => {
    const timer = useRef(0);
    const held = useRef(false);
    return (
      <div ref={ref} className="group/tool relative flex h-[38px] w-[52px] flex-none [@media(max-height:700px)]:h-[32px]">
        <button
          type="button"
          className="tv-rail-btn h-full w-full before:inset-x-[9px] before:inset-y-[3px] [@media(max-height:700px)]:before:inset-y-0"
          data-active={active || undefined}
          data-on={on || undefined}
          data-tip={label}
          data-tip-side="right"
          data-testid={testId}
          data-tool={tool}
          aria-label={label}
          aria-pressed={pressed}
          onPointerDown={(e) => {
            // A long press opens the flyout, as on TradingView's touch layout.
            held.current = false;
            if (!onArrow || e.pointerType === 'mouse') return;
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => {
              held.current = true;
              onArrow();
            }, 450);
          }}
          onPointerUp={() => window.clearTimeout(timer.current)}
          onPointerLeave={() => window.clearTimeout(timer.current)}
          onContextMenu={(e) => e.preventDefault()}
          onClick={() => {
            if (held.current) {
              held.current = false;
              return;
            }
            onClick();
          }}
        >
          {children}
        </button>
        {onArrow && (
          <button
            type="button"
            aria-label={arrowLabel ?? `${label}: more`}
            data-tip={arrowLabel}
            data-tip-side="right"
            data-testid={arrowTestId}
            data-group={group}
            onClick={onArrow}
            className={cx(
              'absolute right-0 top-[2px] flex h-[34px] w-[11px] items-center justify-center rounded-l-[4px] text-tv-muted hover:bg-tv-hover hover:text-white [@media(max-height:700px)]:top-0 [@media(max-height:700px)]:h-full',
              arrowOpen ? 'bg-tv-hover opacity-100' : 'opacity-0 group-hover/tool:opacity-100 focus-visible:opacity-100'
            )}
          >
            <TvIcon name="groupArrow" size={10} />
          </button>
        )}
      </div>
    );
  }
);
RailButton.displayName = 'RailButton';

const Divider: React.FC = () => <span className="mx-auto my-[6px] h-px w-[38px] flex-none bg-tv-line" aria-hidden="true" />;

const FlyoutRow: React.FC<{
  id: string;
  label: string;
  hint?: string;
  active: boolean;
  favorite?: boolean;
  /** A tool TradingView lists and OpenView cannot draw yet: the row is dimmed and says so. */
  off?: boolean;
  onPick: () => void;
  onFavorite?: () => void;
}> = ({ id, label, hint, active, favorite, off, onPick, onFavorite }) => (
  <div
    role="menuitem"
    tabIndex={0}
    className={cx('tv-tool-row group/row', off && '[&>span]:opacity-40')}
    data-active={active || undefined}
    data-testid="drawing-flyout-item"
    data-tool={id}
    data-off={off || undefined}
    aria-disabled={off || undefined}
    title={off ? `${label} is not available in OpenView yet` : undefined}
    onClick={onPick}
    onKeyDown={(e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        onPick();
      }
    }}
  >
    <span className="flex h-7 w-7 flex-none items-center justify-center">
      <ToolIcon name={id} size={28} />
    </span>
    <span className="min-w-0 flex-1 truncate pl-1 leading-[18px]">{label}</span>
    {hint && <span className="flex-none pl-3 text-[12px] text-tv-muted">{hint}</span>}
    {onFavorite && (
      <button
        type="button"
        aria-label={favorite ? 'Remove from favorites' : 'Add to favorites'}
        aria-pressed={!!favorite}
        data-testid="drawing-flyout-star"
        onClick={(e) => {
          e.stopPropagation();
          onFavorite();
        }}
        className={cx(
          'ml-[29px] mr-[2px] flex h-6 w-6 flex-none items-center justify-center rounded-[4px] hover:bg-tv-active',
          favorite ? 'text-[#f9a825] opacity-100' : 'text-tv-muted opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100'
        )}
      >
        <TvIcon name={favorite ? 'starFilled' : 'star'} size={18} />
      </button>
    )}
  </div>
);

/** A text-only row of the lock, hide and remove dropdowns (32px, as TradingView renders them). */
const PlainRow: React.FC<{ label: string; active?: boolean; disabled?: boolean; testId?: string; onClick?: () => void; children?: React.ReactNode }> = ({
  label,
  active,
  disabled,
  testId,
  onClick,
  children,
}) => (
  <button
    type="button"
    role="menuitem"
    className="tv-menu-item"
    data-active={active || undefined}
    aria-pressed={active}
    disabled={disabled}
    data-testid={testId}
    onClick={onClick}
  >
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {children}
  </button>
);

/** TradingView's 38x20 switch at the end of a dropdown row. */
const MiniSwitch: React.FC<{ on: boolean }> = ({ on }) => (
  <span className={cx('relative ml-3 inline-block h-[20px] w-[38px] flex-none rounded-full transition-colors', on ? 'bg-tv-white' : 'bg-tv-divider')} aria-hidden="true">
    <span className={cx('absolute top-[3px] h-[14px] w-[14px] rounded-full transition-all', on ? 'left-[21px] bg-black' : 'left-[3px] bg-tv-white')} />
  </span>
);

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export const DrawingToolbar: React.FC<DrawingToolbarProps> = ({
  chartId,
  activeTool,
  onSelectTool,
  onClearDrawings,
  indicatorCount,
  indicatorsHidden,
  onToggleIndicatorsHidden,
  onRemoveIndicators,
  onZoomIn,
}) => {
  const prefs = useDrawingPrefs();
  const drawingCount = useDrawingCount(chartId);
  /** Id of the open flyout: a tool group, or cursors / icons / magnet / lock / hide / remove. */
  const [open, setOpen] = useState<string | null>(null);
  const [anchorBox, setAnchorBox] = useState<{ x: number; y: number } | null>(null);
  const [emojiTab, setEmojiTab] = useState(0);
  const refs = useRef<Record<string, HTMLDivElement | null>>({});
  const coarse = useMediaQuery('(pointer: coarse)');
  const emojiScroll = useRef<HTMLDivElement | null>(null);

  const toggle = (id: string) => {
    if (open === id) {
      setOpen(null);
      return;
    }
    const r = refs.current[id]?.getBoundingClientRect();
    // TradingView hangs every flyout 1px right of the rail, 6px above its button.
    setAnchorBox(r ? { x: r.right + 1, y: r.top - 6 } : null);
    setOpen(id);
  };
  const close = () => setOpen(null);
  const setRef = (id: string) => (el: HTMLDivElement | null) => {
    refs.current[id] = el;
  };

  useEffect(() => {
    if (!open) return;
    const onResize = () => setOpen(null);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [open]);

  const pick = (group: ToolGroup, tool: ToolEntry) => {
    close();
    if (tool.off) {
      // An error toast (with its warning sign): the plain one at the foot of a dark chart went unseen.
      toast(`${tool.label} is not available in OpenView yet.`, 'error');
      return;
    }
    drawingPrefs.used(group.id, tool.id);
    onSelectTool(activeTool === tool.id ? null : tool.id);
  };

  const flyoutProps = (id: string, width: number, testId: string) => ({
    open: open === id,
    onClose: close,
    anchor: refs.current[id] ?? null,
    point: open === id ? anchorBox : null,
    width,
    testId,
    // ref/tv/auth 65: at 1440x900 the shapes flyout ends at the window bottom.
    flush: true,
  });

  const cursorEntry = CURSORS.find((c) => c.mode === prefs.cursor) ?? CURSORS[0];
  const emojiActive = !!activeTool && activeTool.startsWith('emoji:');

  return (
    <aside className="no-scrollbar flex w-[52px] flex-none flex-col overflow-y-auto rounded-tr-[4px] bg-tv-bg pt-[6px]" data-testid="drawing-toolbar">
      <RailButton
        ref={setRef('cursors')}
        label={cursorEntry.label}
        active={!activeTool}
        testId="cursor-tool"
        tool={cursorEntry.id}
        onClick={() => (coarse && !activeTool ? toggle('cursors') : onSelectTool(null))}
        onArrow={() => toggle('cursors')}
        arrowOpen={open === 'cursors'}
        arrowLabel="Cursors"
        arrowTestId="drawing-group-arrow"
        group="cursors"
      >
        <ToolIcon name={cursorEntry.id} size={28} />
      </RailButton>

      {TOOL_GROUPS.map((group) => {
        const all = group.sections.flatMap((s) => s.tools);
        const usable = all.filter((t) => !t.off);
        const activeInGroup = all.find((t) => t.id === activeTool);
        const shown = activeInGroup ?? usable.find((t) => t.id === prefs.lastUsed[group.id]) ?? usable[0] ?? all[0];
        return (
          <RailButton
            key={group.id}
            ref={setRef(group.id)}
            label={shown.label}
            active={!!activeInGroup}
            testId="drawing-tool"
            tool={shown.id}
            onClick={() => (coarse || shown.off ? toggle(group.id) : pick(group, shown))}
            onArrow={() => toggle(group.id)}
            arrowOpen={open === group.id}
            arrowLabel={group.name}
            arrowTestId="drawing-group-arrow"
            group={group.id}
          >
            <ToolIcon name={shown.id} size={28} />
          </RailButton>
        );
      })}

      <RailButton ref={setRef('icons')} label="Icon" active={emojiActive} testId="drawing-icons" onClick={() => toggle('icons')} arrowOpen={open === 'icons'}>
        {emojiActive && activeTool ? <span className="text-[20px] leading-none">{activeTool.slice(6)}</span> : <TvIcon name="toolIcon" size={28} />}
      </RailButton>

      <Divider />
      <RailButton label="Measure" active={activeTool === 'measure'} testId="drawing-tool" tool="measure" onClick={() => onSelectTool(activeTool === 'measure' ? null : 'measure')}>
        <TvIcon name="toolMeasure" size={28} />
      </RailButton>
      <RailButton label="Zoom in" onClick={onZoomIn}>
        <TvIcon name="toolZoom" size={28} />
      </RailButton>

      <Divider />
      <RailButton
        ref={setRef('magnet')}
        label="Magnet mode snaps drawings placed near price bars to the closest OHLC value"
        on={prefs.magnetOn}
        pressed={prefs.magnetOn}
        testId="toggle-magnet"
        onClick={() => drawingPrefs.set({ magnetOn: !prefs.magnetOn })}
        onArrow={() => toggle('magnet')}
        arrowOpen={open === 'magnet'}
        arrowLabel="Magnets"
        arrowTestId="drawing-group-arrow"
        group="magnet"
      >
        {prefs.magnetMode === 'strong' ? <ToolIcon name="strongMagnet" size={28} /> : <TvIcon name="toolMagnet" size={28} />}
      </RailButton>
      <RailButton label="Stay in drawing mode" on={prefs.keep} pressed={prefs.keep} testId="toggle-keep-drawing" onClick={() => drawingPrefs.set({ keep: !prefs.keep })}>
        <TvIcon name="toolKeep" size={28} />
      </RailButton>
      <RailButton
        ref={setRef('lock')}
        label="Lock all drawings"
        on={prefs.lockAll}
        pressed={prefs.lockAll}
        testId="toggle-lock"
        onClick={() => drawingPrefs.set({ lockAll: !prefs.lockAll })}
        onArrow={() => toggle('lock')}
        arrowOpen={open === 'lock'}
        arrowLabel="Lock all"
        arrowTestId="drawing-group-arrow"
        group="lock"
      >
        <TvIcon name={prefs.lockAll ? 'lockClosed' : 'toolLock'} size={28} />
      </RailButton>
      <RailButton
        ref={setRef('hide')}
        label="Hide all drawings"
        on={prefs.hideAll}
        pressed={prefs.hideAll}
        testId="toggle-hide"
        onClick={() => drawingPrefs.set({ hideAll: !prefs.hideAll })}
        onArrow={() => toggle('hide')}
        arrowOpen={open === 'hide'}
        arrowLabel="Hide all"
        arrowTestId="drawing-group-arrow"
        group="hide"
      >
        <TvIcon name="toolHide" size={28} />
      </RailButton>

      <Divider />
      <RailButton ref={setRef('remove')} label="Remove objects" testId="remove-drawings" onClick={() => toggle('remove')} arrowOpen={open === 'remove'}>
        <TvIcon name="toolRemove" size={28} />
      </RailButton>

      {/* Cursors (ref/tv/auth 32) */}
      <Popover {...flyoutProps('cursors', 264, 'cursor-flyout')}>
        {CURSORS.map((c) => (
          <React.Fragment key={c.id}>
            {c.id === 'eraser' && <MenuSeparator />}
            <FlyoutRow
              id={c.id}
              label={c.label}
              active={!activeTool && c.mode === prefs.cursor}
              favorite={prefs.favorites.includes(c.id)}
              onFavorite={() => drawingPrefs.toggleFavorite(c.id)}
              onPick={() => {
                close();
                if (!c.mode) {
                  toast(`The ${c.label.toLowerCase()} cursor is not available in OpenView yet.`);
                  return;
                }
                drawingPrefs.set({ cursor: c.mode });
                onSelectTool(null);
              }}
            />
          </React.Fragment>
        ))}
        <MenuSeparator />
        <PlainRow label="Values tooltip on long press" disabled>
          <MiniSwitch on={false} />
        </PlainRow>
      </Popover>

      {/* Tool groups (25-30) */}
      {TOOL_GROUPS.map((group) => (
        <Popover key={group.id} {...flyoutProps(group.id, group.width, 'drawing-flyout')}>
          {group.sections.map((section, i) => (
            <React.Fragment key={section.title}>
              {i > 0 && <MenuSeparator />}
              <div className="tv-menu-label">{section.title}</div>
              {section.tools.map((tool) => (
                <FlyoutRow
                  key={tool.id}
                  id={tool.id}
                  label={tool.label}
                  hint={tool.hint}
                  active={tool.id === activeTool}
                  favorite={prefs.favorites.includes(tool.id)}
                  off={tool.off}
                  onPick={() => pick(group, tool)}
                  onFavorite={() => drawingPrefs.toggleFavorite(tool.id)}
                />
              ))}
            </React.Fragment>
          ))}
        </Popover>
      ))}

      {/* Icons (31): category strip, emoji grid, type tabs */}
      <Popover {...flyoutProps('icons', 354, 'emoji-flyout')} className="!p-0">
        <div className="flex h-[min(679px,calc(100vh-16px))] flex-col">
          <div className="flex h-[48px] flex-none items-start border-b border-tv-border px-[6px] pt-[6px]">
            {EMOJI_SECTIONS.map((section, i) => (
              <button
                key={section.title}
                type="button"
                aria-label={section.title}
                data-tip={section.title}
                className={cx(
                  'relative flex h-[38px] w-[38px] flex-none items-center justify-center rounded-[6px] text-[20px] hover:bg-tv-hover',
                  emojiTab === i && 'after:absolute after:inset-x-0 after:bottom-[-3px] after:h-[3px] after:bg-tv-accent'
                )}
                onClick={() => {
                  setEmojiTab(i);
                  emojiScroll.current?.querySelector(`[data-section="${i}"]`)?.scrollIntoView({ block: 'start' });
                }}
              >
                {section.items[0]}
              </button>
            ))}
          </div>
          <div ref={emojiScroll} className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pb-2 pl-[6px]">
            {EMOJI_SECTIONS.map((section, i) => (
              <div key={section.title} data-section={i}>
                <div className="tv-menu-label !min-h-[30px] !px-[12px]">{section.title}</div>
                <div className="grid w-[342px] grid-cols-[repeat(9,38px)] max-md:w-auto max-md:grid-cols-[repeat(auto-fill,38px)]">
                  {section.items.map((char) => (
                    <button
                      key={char}
                      type="button"
                      data-testid="emoji-item"
                      data-emoji={char}
                      className={cx('flex h-[38px] w-[38px] items-center justify-center rounded-[6px] text-[24px] leading-none hover:bg-tv-hover', activeTool === `emoji:${char}` && 'bg-tv-active')}
                      onClick={() => {
                        close();
                        onSelectTool(`emoji:${char}`);
                      }}
                    >
                      {char}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="flex h-[47px] flex-none items-start justify-center border-t border-tv-border">
            {['Emojis', 'Stickers', 'Icons'].map((tab, i) => (
              <button
                key={tab}
                type="button"
                className={cx(
                  'relative h-[43px] px-[12px] text-[16px]',
                  i === 0 ? 'text-tv-accent after:absolute after:inset-x-[12px] after:bottom-0 after:h-[3px] after:bg-tv-accent' : 'text-tv-dim hover:text-tv-white'
                )}
                onClick={() => i > 0 && toast(`${tab} are not available in OpenView yet.`)}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>
      </Popover>

      {/* Magnet (33) */}
      <Popover {...flyoutProps('magnet', 203, 'magnet-menu')}>
        {(['weak', 'strong'] as const).map((mode) => (
          <button
            key={mode}
            type="button"
            role="menuitem"
            className="tv-menu-item !min-h-[40px] !gap-1 !px-1"
            data-active={(prefs.magnetOn && prefs.magnetMode === mode) || undefined}
            data-testid={`magnet-${mode}`}
            onClick={() => {
              close();
              drawingPrefs.set({ magnetOn: true, magnetMode: mode });
            }}
          >
            <span className="flex h-7 w-7 flex-none items-center justify-center">
              <ToolIcon name={mode === 'weak' ? 'weakMagnet' : 'strongMagnet'} size={28} />
            </span>
            <span className="flex-1">{mode === 'weak' ? 'Weak magnet' : 'Strong magnet'}</span>
          </button>
        ))}
        <MenuSeparator />
        <PlainRow label="Snap to indicators" disabled>
          <MiniSwitch on={false} />
        </PlainRow>
      </Popover>

      {/* Lock all (34) */}
      <Popover {...flyoutProps('lock', 122, 'lock-menu')}>
        <PlainRow label="Lock drawings" active={prefs.lockAll} testId="lock-menu-drawings" onClick={() => { close(); drawingPrefs.set({ lockAll: !prefs.lockAll }); }} />
        <PlainRow label="Lock indicators" disabled />
        <PlainRow label="Lock all" active={prefs.lockAll} testId="lock-menu-all" onClick={() => { close(); drawingPrefs.set({ lockAll: !prefs.lockAll }); }} />
      </Popover>

      {/* Hide all (35) */}
      <Popover {...flyoutProps('hide', 188, 'hide-menu')}>
        <PlainRow label="Hide drawings" active={prefs.hideAll} testId="hide-menu-drawings" onClick={() => { close(); drawingPrefs.set({ hideAll: !prefs.hideAll }); }} />
        <PlainRow
          label="Hide indicators"
          active={indicatorsHidden}
          disabled={indicatorCount === 0}
          testId="hide-menu-indicators"
          onClick={() => {
            close();
            onToggleIndicatorsHidden();
          }}
        />
        <PlainRow label="Hide positions and orders" disabled />
        <PlainRow
          label="Hide all"
          active={prefs.hideAll && (indicatorsHidden || indicatorCount === 0)}
          testId="hide-menu-all"
          onClick={() => {
            close();
            const hide = !(prefs.hideAll && (indicatorsHidden || indicatorCount === 0));
            drawingPrefs.set({ hideAll: hide });
            if (indicatorCount > 0 && indicatorsHidden !== hide) onToggleIndicatorsHidden();
          }}
        />
      </Popover>

      {/* Remove objects (36) */}
      <Popover {...flyoutProps('remove', 289, 'remove-menu')}>
        <PlainRow
          label={`Remove ${plural(drawingCount, 'drawing')}`}
          testId="remove-menu-drawings"
          onClick={() => {
            close();
            onClearDrawings();
          }}
        />
        <PlainRow
          label={`Remove ${plural(indicatorCount, 'indicator')}`}
          testId="remove-menu-indicators"
          onClick={() => {
            close();
            onRemoveIndicators();
          }}
        />
        <PlainRow
          label={`Remove ${plural(drawingCount, 'drawing')} & ${plural(indicatorCount, 'indicator')}`}
          testId="remove-menu-all"
          onClick={() => {
            close();
            onClearDrawings();
            onRemoveIndicators();
          }}
        />
        <MenuSeparator />
        <PlainRow label="Always remove locked drawings" testId="remove-menu-locked" onClick={() => drawingPrefs.set({ removeLocked: !prefs.removeLocked })}>
          <MiniSwitch on={prefs.removeLocked} />
        </PlainRow>
      </Popover>
    </aside>
  );
};
