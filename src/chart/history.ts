/** One command per completed interaction. Never rewind an entire workspace to undo one edit. */
type Command = (undo: boolean) => boolean;
const histories = new Map<string, Map<string, EditHistory>>();
const LIMIT = 60;

export function historyFor(chart: string, symbol: string): EditHistory {
  let scopes = histories.get(chart);
  if (!scopes) histories.set(chart, scopes = new Map());
  let history = scopes.get(symbol);
  if (!history) scopes.set(symbol, history = new EditHistory());
  return history;
}

export function forgetChart(chart: string) {
  histories.get(chart)?.forEach(scope => scope.clear());
}

function equal(a: unknown, b: unknown) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

class EditHistory {
  private past: Command[] = [];
  private future: Command[] = [];
  private listeners = new Set<() => void>();
  private applying = false;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  canUndo = () => this.past.length > 0;
  canRedo = () => this.future.length > 0;
  undo = () => this.move(this.past, this.future);
  redo = () => this.move(this.future, this.past);

  clear() {
    this.past = [];
    this.future = [];
    this.listeners.forEach(fn => fn());
  }

  private move(source: Command[], target: Command[]) {
    if (this.applying) return;
    const apply = source.pop();
    if (!apply) return;
    this.applying = true;
    try {
      // A stale inverse is discarded, not applied to somebody else's later version.
      if (apply(source === this.past)) target.push(apply);
    } finally {
      this.applying = false;
      this.listeners.forEach(fn => fn());
    }
  }

  private record(command: Command) {
    if (this.applying) return;
    this.past.push(command);
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.listeners.forEach(fn => fn());
  }

  value<T>(before: T, after: T, read: () => T, write: (value: T) => void) {
    if (equal(before, after)) return;
    this.record(undo => {
      if (!equal(read(), undo ? after : before)) return false;
      write(undo ? before : after);
      return true;
    });
  }

  entities<T extends { id: string }>(before: T[], after: T[], read: () => T[], write: (items: T[]) => void) {
    const old = new Map(before.map(item => [item.id, item]));
    const next = new Map(after.map(item => [item.id, item]));
    const touched = new Set([...old.keys(), ...next.keys()].filter(id => !equal(old.get(id), next.get(id))));
    const common = (list: T[]) => list.filter(item => old.has(item.id) && next.has(item.id)).map(item => item.id);
    const reordered = !equal(common(before), common(after));
    if (!touched.size && !reordered) return;
    this.record(undo => {
      const current = read();
      const byId = new Map(current.map(item => [item.id, item]));
      const expected = undo ? next : old;
      const target = undo ? before : after;
      for (const id of touched) if (!equal(expected.get(id), byId.get(id))) return false;
      // Reordering is relative to the list we saw; never guess after a competing reorder.
      if (reordered && !equal([...expected.keys()], [...byId.keys()])) return false;
      const result = reordered ? [] : current.filter(item => !touched.has(item.id));
      for (let i = 0; i < target.length; i++) {
        const item = target[i];
        if (touched.has(item.id)) result.splice(i, 0, item);
        else if (reordered) result.push(byId.get(item.id)!);
      }
      write(result);
      return true;
    });
  }
}
