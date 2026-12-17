import React from 'react';
import { formatPrice } from '../lib/format';
import { cx } from './ui';
import { IconClose, IconPause, IconPlay, IconStepBack, IconStepForward } from './icons';

/** Floating bar replay controls at the bottom of the chart. */

interface ReplayBarProps {
  isPlaying: boolean;
  onTogglePlay: () => void;
  onStepForward: () => void;
  onStepBackward: () => void;
  speed: number;
  onSelectSpeed: (speed: number) => void;
  onExitReplay: () => void;
  currentBarTime?: string;
  currentBarPrice?: number;
}

const SPEEDS = [0.5, 1, 2, 5, 10];

export const ReplayBar: React.FC<ReplayBarProps> = ({
  isPlaying,
  onTogglePlay,
  onStepForward,
  onStepBackward,
  speed,
  onSelectSpeed,
  onExitReplay,
  currentBarTime,
  currentBarPrice,
}) => (
  <div
    className="absolute bottom-3 left-1/2 z-30 flex max-w-[calc(100%-16px)] -translate-x-1/2 select-none items-center gap-1 rounded-md border border-tv-line bg-tv-panel px-2 py-1.5 text-[13px] shadow-lg"
    data-testid="replay-bar"
  >
    <span className="px-1.5 text-tv-dim max-md:hidden">Replay</span>
    {currentBarTime && <span className="px-1 tabular-nums text-tv-muted max-md:hidden">{currentBarTime}</span>}
    {currentBarPrice !== undefined && currentBarPrice > 0 && (
      <span className="px-1 tabular-nums text-tv-text max-md:hidden">{formatPrice(currentBarPrice)}</span>
    )}
    <span className="tv-sep max-md:hidden" />
    <button type="button" className="tv-icon-btn" data-tip="Back one bar" data-tip-side="top" aria-label="Back one bar" onClick={onStepBackward}>
      <IconStepBack />
    </button>
    <button
      type="button"
      className="flex h-[30px] w-[36px] items-center justify-center rounded-[4px] bg-tv-accent text-white hover:bg-tv-accent-hover max-md:h-10 max-md:w-11"
      data-tip={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
      data-tip-side="top"
      aria-label={isPlaying ? 'Pause' : 'Play'}
      data-testid="replay-play"
      onClick={onTogglePlay}
    >
      {isPlaying ? <IconPause /> : <IconPlay />}
    </button>
    <button type="button" className="tv-icon-btn" data-tip="Forward one bar (Shift + →)" data-tip-side="top" aria-label="Forward one bar" onClick={onStepForward}>
      <IconStepForward />
    </button>
    <span className="tv-sep" />
    {SPEEDS.map((s) => (
      <button
        key={s}
        type="button"
        onClick={() => onSelectSpeed(s)}
        aria-pressed={speed === s}
        className={cx(
          'h-[26px] rounded-[4px] px-1.5 tabular-nums max-md:h-9 max-md:px-2',
          speed === s ? 'bg-tv-hover text-tv-accent' : 'text-tv-dim hover:bg-tv-hover hover:text-tv-text'
        )}
      >
        {s}x
      </button>
    ))}
    <span className="tv-sep" />
    <button
      type="button"
      className="tv-icon-btn"
      data-tip="Exit replay (Esc)"
      data-tip-side="top"
      aria-label="Exit replay"
      data-testid="replay-exit"
      onClick={onExitReplay}
    >
      <IconClose />
    </button>
  </div>
);
