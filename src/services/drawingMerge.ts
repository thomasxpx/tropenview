import { DRAWING_PREFIX, MAX_DRAWINGS, fingerprint } from '../shared/sync.ts';

// The document and layout snapshots stay v2. Only the local sync ledger needs an ordered
// list of fingerprints to tell an untouched drawing from an edit or an intentional deletion.
type DrawingBase = Array<[string, string]>;
export type KnownKey = [number, string | null, DrawingBase?];
type Shape = { id: string };

function parse(raw: string | null): Shape[] | undefined {
  if (raw === null) return [];
  try {
    const doc = JSON.parse(raw);
    if (doc?.v !== 2 || !Array.isArray(doc.drawings)) return;
    const ids = new Set<string>();
    for (const shape of doc.drawings) {
      if (!shape || typeof shape.id !== 'string' || !shape.id || ids.has(shape.id)) return;
      ids.add(shape.id);
    }
    return doc.drawings;
  } catch {
    return undefined; // Never interpret unreadable work as an empty chart.
  }
}

// A sanitized drawing may have its fields in a different order than the original writer used.
function digest(shape: Shape) {
  return fingerprint(JSON.stringify(shape, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  }));
}

export function drawingBase(raw: string | null): DrawingBase | undefined {
  return parse(raw)?.map(shape => [shape.id, digest(shape)]);
}

export function knownKey(key: string, version: number, print: string | null, raw: string | null): KnownKey {
  const base = key.startsWith(DRAWING_PREFIX) && drawingBase(raw);
  return base ? [version, print, base] : [version, print];
}

/** Rebase local operations on the accepted document. Delete beats a concurrent modification;
 * competing geometry on the same ID keeps the accepted shape. No remote-only ID is removed. */
export function mergeDrawings(base: DrawingBase, local: string | null, accepted: string | null): string | null | undefined {
  const mine = parse(local), theirs = parse(accepted);
  if (!mine || !theirs) return;
  const previous = new Map(base);
  const left = new Map(mine.map(shape => [shape.id, shape]));
  const right = new Map(theirs.map(shape => [shape.id, shape]));
  const merged = new Map(right);
  for (const [id, print] of base) {
    const own = left.get(id), remote = right.get(id);
    if (!own || !remote) merged.delete(id);
    else if (digest(remote) === print && digest(own) !== print) merged.set(id, own);
  }
  for (const shape of mine) if (!previous.has(shape.id) && !right.has(shape.id)) merged.set(shape.id, shape);
  // Reapply an intentional local reorder only if the other side didn't also reorder surviving IDs.
  const common = (id: string) => previous.has(id) && merged.has(id);
  const order = (ids: Iterable<string>) => JSON.stringify([...ids].filter(common));
  const oldOrder = order(previous.keys());
  const reordered = order(left.keys()) !== oldOrder && order(right.keys()) === oldOrder;
  if (merged.size > MAX_DRAWINGS) return;
  const drawings = [...merged.values()];
  if (reordered) {
    const ids = [...left.keys()].filter(common);
    let at = 0;
    for (let i = 0; i < drawings.length; i++) if (common(drawings[i].id)) drawings[i] = merged.get(ids[at++])!;
  }
  if (drawings.length === 0 && accepted === null) return null;
  if (drawings.length === theirs.length && drawings.every((shape, i) => shape === theirs[i])) return accepted;
  return JSON.stringify({ v: 2, drawings });
}
