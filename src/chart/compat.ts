import type { ChartEngine } from './engine';

/**
 * The few chart calls the canvas overlays (SMC, zones, sessions, volume
 * profiles, …) were written against when OpenView ran on klinecharts, served
 * here by the Lightweight Charts engine so those overlays keep working.
 */

interface OverlayBox {
  width: number;
  height: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface OverlayPoint {
  timestamp?: number;
  dataIndex?: number;
  value?: number;
}

export interface OverlayChart {
  getSize(paneId?: string, position?: string): OverlayBox | null;
  convertToPixel(point: OverlayPoint, options?: { paneId?: string }): { x?: number; y?: number };
  subscribeAction(name: string, callback: () => void): void;
  unsubscribeAction(name: string, callback: () => void): void;
}

export function createOverlayChart(getEngine: () => ChartEngine | null, bus: Set<() => void>): OverlayChart {
  return {
    getSize() {
      const engine = getEngine();
      if (!engine) return null;
      const { width, height } = engine.mainPaneSize();
      return { width, height, left: 0, top: 0, right: width, bottom: height };
    },
    convertToPixel(point) {
      const engine = getEngine();
      const out: { x?: number; y?: number } = {};
      if (!engine) return out;
      if (typeof point.timestamp === 'number') {
        const x = engine.xOfIndex(engine.timeToIndex(point.timestamp));
        if (x !== null) out.x = x;
      } else if (typeof point.dataIndex === 'number') {
        const x = engine.xOfIndex(point.dataIndex);
        if (x !== null) out.x = x;
      }
      if (typeof point.value === 'number') {
        const y = engine.yOfPrice(point.value);
        if (y !== null) out.y = y;
      }
      return out;
    },
    subscribeAction(_name, callback) {
      bus.add(callback);
    },
    unsubscribeAction(_name, callback) {
      bus.delete(callback);
    },
  };
}
