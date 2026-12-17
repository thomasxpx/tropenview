/**
 * The page's side of the box's content store (server/alerts/content.ts): pasted images, X posts, TradingView ideas.
 *
 * An image is named by the SHA-256 of its bytes, so the page knows its name before the box does. It is sent to the
 * box (`POST /api/images`) and from then on read from there, by any browser, with a response the browser keeps for
 * good. When the box does not answer (or runs a version without the store), the image is kept in this browser's
 * IndexedDB instead and shown from it; `syncLocalImages` sends such images up the next time the page starts and the
 * box answers, and then drops the local copy.
 */
import { sha256Hex } from '../lib/sha256';
import { IMAGE_MAX_SIDE, IMAGE_TYPES, imageKind, type IdeaData, type PostData } from '../shared/content';
import { boxFetch, boxUrl } from './boxStream';

/** TradingView's own words for the two ways an image is refused. */
export const IMAGE_TOO_LARGE = 'The image being pasted is way too large';
export const IMAGE_INVALID = 'Upload a valid image. The file you uploaded was either not an image or a corrupted image.';
const UNREACHABLE = 'The OpenView service on this box (port 3010) does not answer: posts and ideas come through it.';
const TOO_OLD = 'The OpenView service on this box does not know posts and ideas yet: it runs an older version.';

// --- images kept in this browser ----------------------------------------------------------------------------------

const DB_NAME = 'openview_content_v1';
const STORE = 'images';

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('no IndexedDB'));
      return;
    }
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE);
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error ?? new Error('IndexedDB refused'));
  });
}

async function local<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const handle = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const request = run(handle.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB refused'));
    });
  } finally {
    handle.close();
  }
}

/** The ids of the images this browser keeps for itself (the box has not taken them yet). */
export async function localImages(): Promise<string[]> {
  try {
    return (await local('readonly', (s) => s.getAllKeys())).map(String);
  } catch {
    return [];
  }
}

// --- where an image is read from ------------------------------------------------------------------------------------

/** Images this page has as a blob: what was just pasted, and what was read back from IndexedDB. */
const blobs = new Map<string, string>();
const lookedUp = new Set<string>();
const listeners = new Set<() => void>();

/** Told when an image that the box did not give was found in this browser (the charts paint again). */
export function onLocalImage(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** An image's address on the box. It is read by who sent it: the address carries the person's code. */
function imageUrl(id: string): string {
  return boxUrl('alerts', `/api/images/${id}`);
}

/** What to draw an image from: the blob this page has of it, or the box. */
export function imageSrc(id: string): string {
  return blobs.get(id) ?? imageUrl(id);
}

/** The box did not give an image: it may be one this browser still keeps for itself. */
export function recoverImage(id: string): void {
  if (lookedUp.has(id) || blobs.has(id)) return;
  lookedUp.add(id);
  void local<Blob | undefined>('readonly', (s) => s.get(id))
    .then((blob) => {
      if (!(blob instanceof Blob)) return;
      blobs.set(id, URL.createObjectURL(blob));
      listeners.forEach((fn) => fn());
    })
    .catch(() => undefined);
}

// --- taking an image in -----------------------------------------------------------------------------------------------

/** The size of an image file in px; refuses what TradingView refuses (not an image, or over 2000px on a side). */
export function measureImage(blob: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (img.naturalWidth > IMAGE_MAX_SIDE || img.naturalHeight > IMAGE_MAX_SIDE) reject(new Error(IMAGE_TOO_LARGE));
      else if (img.naturalWidth < 1 || img.naturalHeight < 1) reject(new Error(IMAGE_INVALID));
      else resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(IMAGE_INVALID));
    };
    img.src = url;
  });
}

async function send(id: string, blob: Blob): Promise<'kept' | 'unreachable'> {
  let res: Response;
  try {
    res = await boxFetch('alerts', '/api/images', { method: 'POST', headers: { 'content-type': IMAGE_TYPES[id.slice(65)] ?? blob.type }, body: blob });
  } catch {
    return 'unreachable';
  }
  if (res.ok) return 'kept';
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  // A service from before the store reads the image as the JSON of another route and says so (or knows no such
  // route); it and a service in trouble are like no answer: the image waits in the browser.
  const older = body?.error === 'The body is not JSON.' || body?.error === 'body too large' || res.status === 404;
  if (older || (res.status >= 500 && res.status !== 507)) return 'unreachable';
  throw new Error(body?.error ?? `The box refused the image (${res.status}).`);
}

interface ReadImage {
  id: string;
  width: number;
  height: number;
}

/**
 * An image file read: measured (TradingView's refusals: not an image, or over 2000px on a side), named by the hash
 * of its bytes, and from now on drawn from the page's own copy of it.
 */
export async function readImage(blob: Blob): Promise<ReadImage> {
  const { width, height } = await measureImage(blob);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const kind = imageKind(bytes);
  if (!kind) throw new Error(IMAGE_INVALID);
  const id = `${sha256Hex(bytes)}.${kind}`;
  if (!blobs.has(id)) blobs.set(id, URL.createObjectURL(blob));
  return { id, width, height };
}

/**
 * An image that was read goes to the box, or into this browser when the box does not answer. True when it is kept in
 * this browser only. Rejects when the box refuses it for good.
 */
export async function keepImage(id: string, blob: Blob): Promise<boolean> {
  const sent = await send(id, blob);
  if (sent === 'kept') {
    // The box answers: what waited in this browser can go up too.
    void syncLocalImages();
    return false;
  }
  try {
    await local('readwrite', (s) => s.put(blob, id));
  } catch {
    throw new Error('The image could not be kept: the OpenView service on this box (port 3010) does not answer and this browser gives the page no storage.');
  }
  return true;
}

/** Both: an image taken in from a file (the settings dialog's "change image"). */
export async function storeImage(blob: Blob): Promise<ReadImage & { local: boolean }> {
  const image = await readImage(blob);
  return { ...image, local: await keepImage(image.id, blob) };
}

let syncing: Promise<number> | null = null;

/** Sends the images this browser kept for itself to the box; those it took are dropped here. Returns how many went up. */
export function syncLocalImages(): Promise<number> {
  syncing ??= (async () => {
    let sent = 0;
    for (const id of await localImages()) {
      const blob = await local<Blob | undefined>('readonly', (s) => s.get(id)).catch(() => undefined);
      if (!(blob instanceof Blob)) continue;
      let out: 'kept' | 'unreachable';
      try {
        out = await send(id, blob);
      } catch {
        // The box refuses this one for good (too large for it): it stays here.
        continue;
      }
      if (out === 'unreachable') break;
      // The page goes on showing it from the copy it has; the next page reads it from the box.
      if (!blobs.has(id)) blobs.set(id, URL.createObjectURL(blob));
      await local('readwrite', (s) => s.delete(id)).catch(() => undefined);
      sent++;
    }
    return sent;
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

// --- posts and ideas ----------------------------------------------------------------------------------------------------

async function ask<T>(path: string, link: string): Promise<T> {
  let res: Response;
  try {
    res = await boxFetch('alerts', `${path}?url=${encodeURIComponent(link.trim())}`);
  } catch {
    throw new Error(UNREACHABLE);
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) throw new Error(res.status === 404 && body?.error === 'No such endpoint.' ? TOO_OLD : body?.error ?? `The service on the box answered ${res.status}.`);
  return body;
}

/** An X post, read by the box (once: it keeps it). */
export const fetchPost = (link: string): Promise<PostData> => ask<PostData>('/api/posts', link);
/** A TradingView idea, the same way. */
export const fetchIdea = (link: string): Promise<IdeaData> => ask<IdeaData>('/api/ideas', link);
