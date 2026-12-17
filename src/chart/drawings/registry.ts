import type { XY } from './geom';
import type { Handle, Prim } from './render';
import type { Built, Env, Flags } from './shapes';
import type { DPoint, Drawing, DrawingStyle, ToolDef } from './types';

/**
 * The tools built from TradingView's decoded line tools (ref/tv/code/kit/drawings/src) live in ./tools, one file per
 * flyout group. Each registers what shapes.ts needs: its pieces, and where its anchors and derived points go.
 */

export interface BuildCtx {
  d: Drawing;
  def: ToolDef;
  s: DrawingStyle;
  env: Env;
  f: Flags;
  /** Screen position of the stored points. */
  pts: XY[];
  out: Built;
  prims: Prim[];
  handles: Handle[];
  /** Selected, hovered or being drawn. */
  active: boolean;
  /** One round anchor per stored point. */
  pointHandles(): void;
  /** The drawing's own text, by line. */
  lines: string[];
}

interface ToolImpl {
  build(c: BuildCtx): void;
  /**
   * Anchor `id` was dragged to `p` (`at` in pane px): change `d`, a copy of `start`. Returning false leaves it to the
   * default (the stored point `id` takes `p`).
   */
  drag?(d: Drawing, id: number, p: DPoint, at: XY, env: Env, shift: boolean, start: Drawing): boolean;
  /** Points the tool derives once its clicks are placed. */
  complete?(points: DPoint[], env: Env, shift: boolean): DPoint[];
  /** The point a click or the pointer gives while the tool is placed (a Bars pattern's points sit over their bar). */
  place?(p: DPoint, placed: DPoint[], env: Env, style: DrawingStyle): DPoint;
  /** What the tool works out once, when it is drawn: what it keeps beside its points and style, its final points. */
  create?(d: Drawing, env: Env): void;
  /** A tool of any number of points: a click at `p` ends it instead of adding a point. */
  endsAt?(points: DPoint[], p: DPoint, env: Env): boolean;
  /** `next` is about to replace `prev` (its style, text or data changed in a dialog or menu): the tool may adjust it. */
  changed?(next: Drawing, prev: Drawing, env: Env | null): void;
  /** The drawing `d` (a copy of `start`) moves as a whole by bars and px; false leaves it to the default. */
  move?(d: Drawing, start: Drawing, bars: number, dy: number, env: Env): boolean;
  /** The part of the drawing under a pane point that is written in on its own (a table's cell), or null. */
  part?(d: Drawing, at: XY, env: Env): number[] | null;
  /** Where that part is, in pane px. */
  partBox?(d: Drawing, part: number[], env: Env): { left: number; top: number; width: number; height: number } | null;
  /** A click on the drawing at a pane point: true when the tool took it (the link of a post's or an idea's card). */
  click?(d: Drawing, at: XY, env: Env): boolean;
}

export const TOOL_IMPLS = new Map<string, ToolImpl>();

export function registerTool(ids: string | string[], impl: ToolImpl): void {
  for (const id of Array.isArray(ids) ? ids : [ids]) TOOL_IMPLS.set(id, impl);
}
