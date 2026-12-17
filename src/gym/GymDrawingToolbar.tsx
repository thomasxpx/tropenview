import React, { useRef, useState } from 'react';
import { cx, MenuItem, Popover } from '../components/ui';
import {
  IconBrush,
  IconChannel,
  IconCross,
  IconExtended,
  IconEyeBig,
  IconEyeOffBig,
  IconFib,
  IconHLine,
  IconHRay,
  IconLock,
  IconLong,
  IconMagnet,
  IconParallel,
  IconPriceLine,
  IconProps,
  IconRangeProfile,
  IconRay,
  IconRect,
  IconShort,
  IconText,
  IconTrash,
  IconTrendLine,
  IconUnlock,
  IconVLine,
} from '../components/icons';

/** Left drawing toolbar: one button per tool group, with a flyout for the rest of the group. */

export interface DrawingTool {
  /** klinecharts overlay name ("frvp" is the fixed range volume profile handled by the chart). */
  id: string;
  label: string;
  icon: React.FC<IconProps>;
}

interface ToolGroup {
  id: string;
  tools: DrawingTool[];
}

const GROUPS: ToolGroup[] = [
  {
    id: 'lines',
    tools: [
      { id: 'segment', label: 'Trend line', icon: IconTrendLine },
      { id: 'rayLine', label: 'Ray', icon: IconRay },
      { id: 'straightLine', label: 'Extended line', icon: IconExtended },
      { id: 'horizontalStraightLine', label: 'Horizontal line', icon: IconHLine },
      { id: 'horizontalRayLine', label: 'Horizontal ray', icon: IconHRay },
      { id: 'verticalStraightLine', label: 'Vertical line', icon: IconVLine },
      { id: 'priceLine', label: 'Price line', icon: IconPriceLine },
    ],
  },
  {
    id: 'channels',
    tools: [
      { id: 'priceChannelLine', label: 'Parallel channel', icon: IconChannel },
      { id: 'parallelStraightLine', label: 'Parallel lines', icon: IconParallel },
    ],
  },
  { id: 'fib', tools: [{ id: 'fibonacciLine', label: 'Fib retracement', icon: IconFib }] },
  {
    id: 'shapes',
    tools: [
      { id: 'rect', label: 'Rectangle', icon: IconRect },
      { id: 'brush', label: 'Brush', icon: IconBrush },
    ],
  },
  { id: 'text', tools: [{ id: 'simpleAnnotation', label: 'Text note', icon: IconText }] },
  {
    id: 'positions',
    tools: [
      { id: 'longPosition', label: 'Long position (entry, target, stop)', icon: IconLong },
      { id: 'shortPosition', label: 'Short position (entry, target, stop)', icon: IconShort },
    ],
  },
  { id: 'measure', tools: [{ id: 'frvp', label: 'Fixed range volume profile', icon: IconRangeProfile }] },
];

export const DRAWING_TOOLS: DrawingTool[] = GROUPS.flatMap((g) => g.tools);

interface DrawingToolbarProps {
  /** Active overlay name, or "cursor". */
  activeTool: string;
  onSelectTool: (overlayName: string | null) => void;
  onClearDrawings: () => void;
  magnetEnabled: boolean;
  onToggleMagnet: () => void;
  locked?: boolean;
  onToggleLock?: () => void;
  hidden?: boolean;
  onToggleHidden?: () => void;
}

const BUTTON =
  'flex h-[36px] w-[40px] flex-none items-center justify-center rounded-[4px] transition-colors [@media(max-height:720px)]:h-[30px]';

function buttonClass(active: boolean): string {
  return cx(BUTTON, active ? 'bg-tv-hover text-tv-accent' : 'text-tv-dim hover:bg-tv-hover hover:text-tv-text');
}

export const GymDrawingToolbar: React.FC<DrawingToolbarProps> = ({
  activeTool,
  onSelectTool,
  onClearDrawings,
  magnetEnabled,
  onToggleMagnet,
  locked,
  onToggleLock,
  hidden,
  onToggleHidden,
}) => {
  const [lastUsed, setLastUsed] = useState<Record<string, string>>({});
  const [flyout, setFlyout] = useState<string | null>(null);
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const pick = (group: ToolGroup, tool: DrawingTool) => {
    setLastUsed((prev) => ({ ...prev, [group.id]: tool.id }));
    setFlyout(null);
    onSelectTool(activeTool === tool.id ? null : tool.id);
  };

  const flyoutGroup = GROUPS.find((g) => g.id === flyout) ?? null;

  return (
    <aside className="flex w-[52px] flex-none flex-col items-center gap-[2px] bg-tv-bg py-1.5" data-testid="drawing-toolbar">
      <button
        type="button"
        className={buttonClass(activeTool === 'cursor')}
        data-tip="Cross"
        data-tip-side="right"
        aria-label="Cross"
        onClick={() => onSelectTool(null)}
      >
        <IconCross />
      </button>

      {GROUPS.map((group) => {
        const activeInGroup = group.tools.find((t) => t.id === activeTool);
        const shown = activeInGroup ?? group.tools.find((t) => t.id === lastUsed[group.id]) ?? group.tools[0];
        const Icon = shown.icon;
        return (
          <div
            key={group.id}
            ref={(el) => {
              groupRefs.current[group.id] = el;
            }}
            className="group/tool relative flex"
          >
            <button
              type="button"
              className={buttonClass(!!activeInGroup)}
              data-tip={shown.label}
              data-tip-side="right"
              data-testid="drawing-tool"
              data-tool={shown.id}
              aria-label={shown.label}
              onClick={() => pick(group, shown)}
            >
              <Icon />
            </button>
            {group.tools.length > 1 && (
              <button
                type="button"
                aria-label={`More ${group.id} tools`}
                onClick={() => setFlyout((f) => (f === group.id ? null : group.id))}
                className={cx(
                  'absolute right-[-5px] top-0 flex h-full w-[11px] items-center justify-center rounded-r-[4px] text-tv-muted hover:bg-tv-hover hover:text-tv-text',
                  flyout === group.id ? 'bg-tv-hover opacity-100' : 'opacity-0 group-hover/tool:opacity-100'
                )}
              >
                <svg width="5" height="9" viewBox="0 0 5 9" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
                  <path d="M1 1l3 3.5L1 8" />
                </svg>
              </button>
            )}
          </div>
        );
      })}

      <span className="my-1 h-px w-7 flex-none bg-tv-line" />

      <button
        type="button"
        className={buttonClass(magnetEnabled)}
        data-tip={magnetEnabled ? 'Magnet on: drawings snap to bar prices' : 'Magnet off'}
        data-tip-side="right"
        aria-label="Magnet"
        aria-pressed={magnetEnabled}
        onClick={onToggleMagnet}
      >
        <IconMagnet />
      </button>
      {onToggleLock && (
        <button
          type="button"
          className={buttonClass(!!locked)}
          data-tip={locked ? 'Unlock all drawings' : 'Lock all drawings'}
          data-tip-side="right"
          aria-label="Lock all drawings"
          aria-pressed={!!locked}
          onClick={onToggleLock}
        >
          {locked ? <IconLock /> : <IconUnlock />}
        </button>
      )}
      {onToggleHidden && (
        <button
          type="button"
          className={buttonClass(!!hidden)}
          data-tip={hidden ? 'Show all drawings' : 'Hide all drawings'}
          data-tip-side="right"
          aria-label="Hide all drawings"
          aria-pressed={!!hidden}
          onClick={onToggleHidden}
        >
          {hidden ? <IconEyeOffBig /> : <IconEyeBig />}
        </button>
      )}
      <button
        type="button"
        className={buttonClass(false)}
        data-tip="Remove drawings"
        data-tip-side="right"
        aria-label="Remove drawings"
        onClick={onClearDrawings}
      >
        <IconTrash />
      </button>

      <Popover
        open={!!flyoutGroup}
        onClose={() => setFlyout(null)}
        anchor={flyout ? groupRefs.current[flyout] ?? null : null}
        side="right"
        offset={8}
        minWidth={230}
        testId="drawing-flyout"
      >
        {flyoutGroup?.tools.map((tool) => (
          <MenuItem
            key={tool.id}
            icon={<tool.icon size={24} />}
            label={tool.label}
            active={tool.id === activeTool}
            onClick={() => pick(flyoutGroup, tool)}
          />
        ))}
      </Popover>
    </aside>
  );
};
