import { useSyncExternalStore } from 'react';
import type { DrawingController } from './controller';

/**
 * The drawing controllers of the charts on screen, by chart id, so the left
 * toolbar, the object tree and the UI check reach the drawings of the active
 * chart without going through the Chart component.
 */

const controllers = new Map<string, DrawingController>();
const unsubscribe = new Map<string, () => void>();
const listeners = new Set<() => void>();
let version = 0;

function notify(): void {
  version++;
  listeners.forEach((fn) => fn());
}

export const drawingHub = {
  register(id: string, controller: DrawingController): void {
    unsubscribe.get(id)?.();
    controllers.set(id, controller);
    unsubscribe.set(id, controller.subscribe(notify));
    notify();
  },
  unregister(id: string, controller: DrawingController): void {
    if (controllers.get(id) !== controller) return;
    unsubscribe.get(id)?.();
    unsubscribe.delete(id);
    controllers.delete(id);
    notify();
  },
  get(id: string): DrawingController | null {
    return controllers.get(id) ?? null;
  },
};

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const snapshot = (): number => version;

/** The controller of a chart; the component re-renders whenever its drawings, selection or tool change. */
export function useDrawings(chartId: string): DrawingController | null {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return controllers.get(chartId) ?? null;
}

/** Number of drawings of a chart; re-renders only when the count changes. */
export function useDrawingCount(chartId: string): number {
  const count = (): number => controllers.get(chartId)?.count() ?? 0;
  return useSyncExternalStore(subscribe, count, count);
}
