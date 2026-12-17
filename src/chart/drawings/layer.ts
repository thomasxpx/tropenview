import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, PrimitiveHoveredItem, SeriesAttachedParameter, Time } from 'lightweight-charts';

/**
 * The one series primitive every drawing is painted through: the pane, plus
 * the labels drawings put on the price and time scales. The controller does
 * the painting; this only plugs it into Lightweight Charts.
 */

type Target = Parameters<IPrimitivePaneRenderer['draw']>[0];

export interface LayerPainter {
  paintPane(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  paintPriceAxis(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  paintTimeAxis(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  /** CSS cursor over a pane point, or null for the chart's own. */
  cursorAt(x: number, y: number): string | null;
}

function view(draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void): IPrimitivePaneView {
  const renderer: IPrimitivePaneRenderer = {
    draw: (target: Target) => {
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        context.save();
        try {
          draw(context, mediaSize.width, mediaSize.height);
        } finally {
          context.restore();
        }
      });
    },
  };
  return { zOrder: () => 'top', renderer: () => renderer };
}

export class DrawingLayer implements ISeriesPrimitive<Time> {
  painter: LayerPainter | null = null;
  private request: (() => void) | null = null;
  private readonly pane = [view((ctx, w, h) => this.painter?.paintPane(ctx, w, h))];
  private readonly priceAxis = [view((ctx, w, h) => this.painter?.paintPriceAxis(ctx, w, h))];
  private readonly timeAxis = [view((ctx, w, h) => this.painter?.paintTimeAxis(ctx, w, h))];

  attached(param: SeriesAttachedParameter<Time>): void {
    this.request = param.requestUpdate;
  }

  detached(): void {
    this.request = null;
  }

  requestUpdate(): void {
    this.request?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.pane;
  }

  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.priceAxis;
  }

  timeAxisPaneViews(): readonly IPrimitivePaneView[] {
    return this.timeAxis;
  }

  hitTest(x: number, y: number): PrimitiveHoveredItem | null {
    const cursor = this.painter?.cursorAt(x, y);
    return cursor ? { cursorStyle: cursor, externalId: 'openview-drawing', zOrder: 'top' } : null;
  }
}
