import { alphaOf, toHex, withOpacity } from '../../../lib/color';
import { normalizeInterval } from '../../../lib/intervals';
import { isIntervalSupported } from '../../../services/marketIntervals';
import { CHART_FONT } from '../../primitives';
import type { XY } from '../geom';
import { lowerBars } from '../lowerBars';
import { registerTool } from '../registry';
import type { Env } from '../shapes';
import type { Drawing } from '../types';
import { flag, num, str } from './util';
import { anchoredVwap, barIndexAt, developingLevels, profileInterval, volumeProfile } from './volumeMath';
import type { DevelopingRow, Profile, VBar, VwapRow } from './volumeMath';

/**
 * TradingView's volume line tools (pretty/line-tool-anchored-vwap, line-tool-volume-profile): a study anchored on one
 * bar and drawn up to the last one. The studies themselves run on its servers; their inputs, defaults and colours are
 * its metainfo's, and the numbers hold its answers (volumeMath.ts).
 */

const BLUE = '#2962FF';

/** A drawing of these tools moves along the bars only: its level is worked out. */
const moveAlongBars = (d: Drawing, start: Drawing, bars: number, _dy: number, env: Env): boolean => {
  d.points = start.points.map((p) => ({ time: env.shift(p.time, bars), price: p.price }));
  return true;
};

/** The chart's bars; when its anchor is older than they are, the bars from there (asked for once, then live). */
function barsFrom(env: Env, from: number): { bars: ReadonlyArray<VBar>; loading: boolean } {
  const bars = env.bars;
  if (bars.length === 0 || bars[0].timestamp <= from || !env.symbol) return { bars, loading: false };
  const lower = lowerBars(env.symbol, env.interval, from);
  return lower.state === 'ready' ? { bars: lower.bars, loading: false } : { bars, loading: lower.state === 'loading' };
}

/** The part of a series the pane shows, with one point beyond each edge. */
function visibleSpan(xs: number[], width: number): [number, number] {
  let from = 0;
  while (from < xs.length - 1 && xs[from + 1] < 0) from++;
  let to = xs.length - 1;
  while (to > 0 && xs[to - 1] > width) to--;
  return [from, to];
}

// --- Anchored VWAP -----------------------------------------------------------------------------------------------------

registerTool('anchoredVwap', {
  build(c) {
    const { d, s, env, pts, prims, handles, out } = c;
    const A = d.points[0];
    // Nothing of it shows before the click (TradingView's study is not started while the tool is being placed).
    if (!A || !pts[0] || c.f.draft) return;
    const { bars, loading } = barsFrom(env, A.time);
    const bands = [1, 2, 3].map((n) => ({ on: flag(s[`band${n}`], n === 1), mult: num(s[`mult${n}`], n) }));
    const rows = anchoredVwap(bars, A.time, { source: num(s.source, 5), percent: num(s.bandsMode, 0) === 1, bands });
    const first = rows[0];
    const anchorY = first && Number.isFinite(first.vwap) ? env.y(first.vwap) : pts[0].y;
    handles.push({ id: 0, x: first ? env.x(first.time) : pts[0].x, y: Number.isFinite(anchorY) ? anchorY : pts[0].y });
    out.info = { state: loading ? 'loading' : 'ready', bars: rows.length };
    if (!first) return;
    const xs = rows.map((r) => env.x(r.time));
    const [from, to] = visibleSpan(xs, env.W);
    const line = (value: (r: VwapRow) => number): XY[] => {
      const p: XY[] = [];
      for (let i = from; i <= to; i++) {
        const y = env.y(value(rows[i]));
        if (Number.isFinite(y) && Number.isFinite(xs[i])) p.push({ x: xs[i], y });
      }
      return p;
    };
    // The background between the first pair of bands (the study's `area`), under the lines.
    if (bands[0].on && flag(s.bgOn, true)) {
      const upper = line((r) => r.upper[0]);
      const lower = line((r) => r.lower[0]);
      if (upper.length > 1 && lower.length > 1) prims.push({ k: 'path', pts: [...upper, ...lower.reverse()], closed: true, fill: str(s.bg, 'rgba(76, 175, 80, 0.05)'), nohit: true });
    }
    const last = rows[rows.length - 1];
    const tags: Array<{ value: number; color: string }> = [];
    const plot = (value: (r: VwapRow) => number, color: string, width: number): void => {
      const p = line(value);
      if (p.length > 1) prims.push({ k: 'path', pts: p, color, width });
      if (Number.isFinite(value(last))) tags.push({ value: value(last), color: toHex(color) });
    };
    const colours = ['#4CAF50', '#808000', '#00897B'];
    for (let n = 3; n >= 1; n--) {
      if (!bands[n - 1].on) continue;
      if (flag(s[`lower${n}On`], true)) plot((r) => r.lower[n - 1], str(s[`lower${n}Color`], colours[n - 1]), num(s[`lower${n}Width`], 1));
      if (flag(s[`upper${n}On`], true)) plot((r) => r.upper[n - 1], str(s[`upper${n}Color`], colours[n - 1]), num(s[`upper${n}Width`], 1));
    }
    plot((r) => r.vwap, str(s.vwapColor, '#1E88E5'), num(s.vwapWidth, 1));
    // Its values on the price scale; selected, the anchor's too.
    if (flag(s.priceLabel, true)) out.prices.push(...tags);
    if (c.f.selected && Number.isFinite(first.vwap)) out.prices.push({ value: first.vwap, color: BLUE });
    out.info = {
      state: loading ? 'loading' : 'ready',
      bars: rows.length,
      start: first.time,
      first: first.vwap,
      vwap: last.vwap,
      upper: last.upper.map((v) => (Number.isFinite(v) ? v : null)),
      lower: last.lower.map((v) => (Number.isFinite(v) ? v : null)),
      lines: prims.filter((p) => p.k === 'path' && !p.fill).length,
      filled: prims.some((p) => p.k === 'path' && !!p.fill),
    };
  },
  move: moveAlongBars,
});

// --- Anchored volume profile --------------------------------------------------------------------------------------------

interface Worked {
  key: string;
  profile: Profile | null;
  developing: DevelopingRow[];
}
/** What a profile's bars gave, kept while neither they nor its inputs change (a pan builds the drawing on every frame). */
const worked = new Map<string, Worked>();

/** TradingView's shiftColor: each channel times `by`. */
function shiftColor(color: string, by: number): string {
  const hex = toHex(color).slice(1);
  const part = (i: number): string => Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * by)).toString(16).padStart(2, '0');
  return `#${part(0)}${part(2)}${part(4)}`;
}

registerTool('anchoredVolumeProfile', {
  build(c) {
    const { d, s, env, pts, prims, handles, out } = c;
    const A = d.points[0];
    if (!A || !pts[0] || c.f.draft) return;
    const chart = env.bars;
    if (chart.length === 0) return;
    const last = chart[chart.length - 1];
    const held = chart[0].timestamp <= A.time;
    const firstIdx = held ? barIndexAt(chart, A.time) : 0;
    /** The bar its point is in. */
    const start = held ? chart[firstIdx].timestamp : A.time;
    const anchorX = env.x(start);
    // The interval its bars come from: the first of TradingView's that leaves fewer than 5000 in the range.
    const own = normalizeInterval(env.interval);
    const minutes = (held ? (chart.length - firstIdx) * env.step : last.timestamp + env.step - A.time) / 60_000;
    const interval = profileInterval(minutes, (iv) => iv === own || (!!env.symbol && isIntervalSupported(env.symbol, iv))) ?? own;
    let sub: ReadonlyArray<VBar> = [];
    let state: 'ready' | 'loading' | 'error' = 'ready';
    let version: string;
    if ((interval === own && held) || !env.symbol) {
      sub = chart.slice(firstIdx);
      version = `${chart.length}|${last.timestamp}|${last.high}|${last.low}|${last.close}|${last.volume}`;
    } else {
      const lower = lowerBars(env.symbol, interval, start);
      state = lower.state;
      if (state === 'ready') sub = lower.bars.slice(Math.max(0, barIndexAt(lower.bars, start)));
      version = `${lower.version}|${sub.length}`;
    }
    const middle = env.H / 2;
    if (state !== 'ready' || sub.length === 0) {
      handles.push({ id: 0, x: anchorX, y: middle });
      out.info = { state: state === 'ready' ? 'empty' : state, interval };
      return;
    }
    const opts = { ticksPerRow: num(s.rowsLayout, 0) === 1, rows: num(s.rows, 24), tick: env.tick, vaVolume: num(s.vaVolume, 70) };
    const devPoc = flag(s.devPocOn, false);
    const devVa = flag(s.devVaOn, false);
    const key = [env.symbol, interval, version, start, opts.ticksPerRow, opts.rows, opts.tick, opts.vaVolume, devPoc || devVa].join('|');
    let w = worked.get(d.id);
    if (!w || w.key !== key) {
      const times = chart.slice(firstIdx).map((b) => b.timestamp);
      w = { key, profile: volumeProfile(sub, opts), developing: devPoc || devVa ? developingLevels(times, sub, opts) : [] };
      worked.delete(d.id);
      worked.set(d.id, w);
      if (worked.size > 64) worked.delete(worked.keys().next().value as string);
    }
    const p = w.profile;
    if (!p) {
      handles.push({ id: 0, x: anchorX, y: middle });
      out.info = { state: 'rows', interval };
      return;
    }
    const yOf = (price: number): number => env.y(price);
    const mode = num(s.volume, 0);
    const right = num(s.direction, 1) === 1;
    const percent = num(s.percentWidth, 30);
    // The box behind the rows: from the first bar's left edge to the last bar's right one.
    const boxLeft = Math.round(anchorX - env.barSpacing / 2);
    const boxRight = Math.round(env.x(last.timestamp) + env.barSpacing / 2);
    const top = yOf(p.base + p.count * p.step);
    const bottom = yOf(p.base);
    if (Number.isFinite(top) && Number.isFinite(bottom)) {
      const y0 = Math.round(Math.min(top, bottom));
      const y1 = Math.round(Math.max(top, bottom));
      prims.push({ k: 'path', pts: [{ x: boxLeft, y: y0 }, { x: boxRight, y: y0 }, { x: boxRight, y: y1 }, { x: boxLeft, y: y1 }], closed: true, fill: str(s.boxColor, 'rgba(55, 166, 239, 0.06)'), nohit: true });
    }
    // The rows: on the pane's edge (the study's histogram is placed relative to the pane), as long as their share of
    // the widest row's volume, within the width given in per cent of the pane.
    let widest = 0;
    for (let i = 0; i < p.count; i++) widest = Math.max(widest, p.up[i] + p.down[i]);
    const avg = Math.abs(bottom - top) / p.count;
    const gap = Math.floor(avg) >= 1 ? 1 : 0;
    const base = right ? env.W : 0;
    const sign = right ? -1 : 1;
    const texts: Array<{ text: string; y: number; height: number; color: string }> = [];
    const sums: number[] = [];
    const valuesColor = str(s.valuesColor, '#424242');
    const showValues = flag(s.showValues, false);
    const text = (values: number[]): string => (right ? values.slice().reverse() : values).map((v) => env.fmtVolume(v)).join(' × ');
    let pocWidth = 0;
    if (flag(s.profileOn, true) && widest > 0) {
      for (let i = p.count - 1; i >= 0; i--) {
        const rowTop = yOf(p.base + (i + 1) * p.step);
        const rowBottom = yOf(p.base + i * p.step);
        if (!Number.isFinite(rowTop) || !Number.isFinite(rowBottom)) continue;
        const up = p.up[i];
        const down = p.down[i];
        const inArea = i >= p.vaFrom && i <= p.vaTo;
        const upColor = str(inArea ? s.vaUpColor : s.upColor, inArea ? 'rgba(41, 98, 255, 0.7)' : 'rgba(41, 98, 255, 0.25)');
        const downColor = str(inArea ? s.vaDownColor : s.downColor, inArea ? 'rgba(251, 192, 45, 0.7)' : 'rgba(251, 192, 45, 0.25)');
        let values: number[];
        let colors: string[];
        let shown: number[];
        if (mode === 2) {
          // Delta: the difference in the colour of the larger side, then the smaller side twice, each fainter.
          const more = Math.max(up, down);
          const less = Math.min(up, down);
          const colour = up > down ? upColor : downColor;
          values = [more - less, less, less];
          colors = [colour, withOpacity(colour, alphaOf(colour) / 2), withOpacity(colour, alphaOf(colour) / 4)];
          shown = [more - less];
        } else if (mode === 1) {
          values = [up + down];
          colors = [upColor];
          shown = values;
        } else {
          values = [up, down];
          colors = [upColor, downColor];
          shown = values;
        }
        if (showValues && mode !== 2) values.forEach((v, k) => (sums[k] = (sums[k] || 0) + v));
        if (rowTop > env.H || rowBottom < 0) continue;
        const room = Math.max((percent * env.W) / 100 - values.length, 0);
        const y0 = Math.round(rowTop);
        const height = Math.max(Math.round(rowBottom) - y0 - gap, 1);
        let at = base;
        values.forEach((v, k) => {
          const to = at + sign * ((room * v) / widest);
          if (Math.abs(to - at) < 0.5) return;
          const x0 = Math.round(at);
          const x1 = Math.round(to);
          at = to;
          prims.push({ k: 'path', pts: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y0 + height }, { x: x0, y: y0 + height }], closed: true, fill: colors[k], hitFill: true });
        });
        if (i === p.pocRow) pocWidth = Math.abs(at - base);
        if (showValues) texts.push({ text: text(shown), y: rowTop, height: rowBottom - rowTop, color: valuesColor });
      }
      // The sums under the lowest row, in a lighter shade.
      if (sums.length > 0) texts.push({ text: text(sums), y: bottom, height: avg, color: shiftColor(valuesColor, 1.5) });
    }
    if (texts.length > 0) {
      // One size for all of them: what the smallest row allows; under 7.5px they are left out.
      const size = Math.min(...texts.map((t) => Math.min(Math.round((1.7 * env.W) / t.text.length), Math.round(0.6 * t.height))));
      if (size >= 7.5) {
        prims.push({
          k: 'custom',
          nohit: true,
          paint(ctx) {
            ctx.font = `${size}px ${CHART_FONT}`;
            ctx.textAlign = right ? 'right' : 'left';
            ctx.textBaseline = 'alphabetic';
            for (const t of texts) {
              ctx.fillStyle = t.color;
              ctx.fillText(t.text, base + 3 * sign, t.y + 0.7 * t.height);
            }
          },
        });
      }
    }
    // POC, VAH and VAL run across the pane.
    const levels: Array<{ on: boolean; value: number; color: string; width: number; dash: number }> = [
      { on: flag(s.pocOn, true), value: p.poc, color: str(s.pocColor, '#F44336'), width: num(s.pocWidth, 2), dash: num(s.pocStyle, 0) },
      { on: flag(s.vahOn, false), value: p.vah, color: str(s.vahColor, BLUE), width: num(s.vahWidth, 2), dash: num(s.vahStyle, 0) },
      { on: flag(s.valOn, false), value: p.val, color: str(s.valColor, BLUE), width: num(s.valWidth, 2), dash: num(s.valStyle, 0) },
    ];
    const onScale = flag(s.labelsOnScale, true);
    for (const l of levels) {
      const y = yOf(l.value);
      if (!l.on || !Number.isFinite(y)) continue;
      prims.push({ k: 'seg', a: { x: 0, y }, b: { x: env.W, y }, color: l.color, width: l.width, dash: l.dash });
      if (onScale) out.prices.push({ value: l.value, color: toHex(l.color) });
    }
    // The developing levels: a step on every bar, from its left edge to its right one.
    const dev = w.developing;
    if (dev.length > 0) {
      const xs = dev.map((r) => env.x(r.time));
      const [from, to] = visibleSpan(xs, env.W);
      const half = env.barSpacing / 2;
      const steps = (value: (r: DevelopingRow) => number, color: string, width: number, dash: number): void => {
        const path: XY[] = [];
        for (let i = from; i <= to; i++) {
          const y = yOf(value(dev[i]));
          if (!Number.isFinite(y) || !Number.isFinite(xs[i])) continue;
          path.push({ x: xs[i] - half, y }, { x: xs[i] + half, y });
        }
        if (path.length > 1) prims.push({ k: 'path', pts: path, color, width, dash });
        const end = value(dev[dev.length - 1]);
        if (onScale && Number.isFinite(end)) out.prices.push({ value: end, color: toHex(color) });
      };
      if (devPoc) steps((r) => r.poc, str(s.devPocColor, '#F44336'), num(s.devPocWidth, 1), num(s.devPocStyle, 0));
      if (devVa) {
        const color = str(s.devVaColor, BLUE);
        steps((r) => r.vah, color, num(s.devVaWidth, 1), num(s.devVaStyle, 0));
        steps((r) => r.val, color, num(s.devVaWidth, 1), num(s.devVaStyle, 0));
      }
    }
    // Its anchor sits on the first of POC, VAH and VAL that shows, and in the middle of the pane when none does.
    const lead = levels.find((l) => l.on);
    const leadY = lead ? yOf(lead.value) : middle;
    handles.push({ id: 0, x: anchorX, y: Number.isFinite(leadY) ? leadY : middle });
    if (c.f.selected && lead && !onScale) out.prices.push({ value: lead.value, color: BLUE });
    out.info = {
      state: 'ready',
      interval,
      bars: sub.length,
      rows: p.count,
      base: p.base,
      step: p.step,
      low: p.low,
      high: p.high,
      poc: p.poc,
      vah: p.vah,
      val: p.val,
      pocRow: p.pocRow,
      area: [p.vaFrom, p.vaTo],
      total: p.total,
      volumes: Array.from(p.up, (v, i) => [v, p.down[i]]),
      box: [boxLeft, boxRight],
      edge: base,
      pocWidth,
      developing: dev.length,
      values: texts.length,
      lines: levels.filter((l) => l.on).length,
      mode,
    };
  },
  move: moveAlongBars,
});
