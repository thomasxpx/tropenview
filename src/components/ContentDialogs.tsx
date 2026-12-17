import React, { useEffect, useRef, useState } from 'react';
import type { DrawingController } from '../chart/drawings/controller';
import { fetchIdea, fetchPost, IMAGE_INVALID, IMAGE_TOO_LARGE, keepImage, measureImage, readImage, syncLocalImages } from '../services/content';
import { IMAGE_DIALOG_MAX_BYTES, IMAGE_DIALOG_MAX_LABEL, PASTE_IMAGE_TYPES, isIdeaUrl, isPostUrl } from '../shared/content';
import { Modal, OpacitySlider, cx, toast, useLatest } from './ui';

/**
 * What TradingView's Content tools need around the chart (chunks 71082 and 81242): the Image dialog
 * (insert-image-dialog, "create-image-drawing-dialog"), the link dialog of Post and Idea (its rename dialog with a
 * placeholder), and the chart's paste and drop: what was copied on the chart first, then an image, then a link to a
 * post or an idea, then any text, which becomes a Text.
 */

const isImage = (type: string): boolean => PASTE_IMAGE_TYPES.includes(type);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const HINT_KEY = 'openview_paste_hint_v1';
/** TradingView's hint after a tool was used from the toolbar: once per kind. */
function pasteHint(kind: string): void {
  try {
    const seen: string[] = JSON.parse(localStorage.getItem(HINT_KEY) ?? '[]');
    if (seen.includes(kind)) return;
    localStorage.setItem(HINT_KEY, JSON.stringify([...seen, kind]));
  } catch {
    return;
  }
  toast(`Next time you can use ${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'} + V for quick paste`, 'info', 5000);
}

/**
 * An image becomes a drawing in the middle of the pane (TradingView's pasteImageAsLineTool): shown at once from the
 * page's own copy while it goes to the box; a file that is refused takes its drawing with it.
 */
async function addImage(controller: DrawingController, file: Blob, transparency = 0): Promise<string | null> {
  let image: Awaited<ReturnType<typeof readImage>>;
  try {
    image = await readImage(file);
  } catch (err) {
    toast(`Couldn't copy: ${messageOf(err)}`, 'error');
    return null;
  }
  const id = controller.addContent('image', { data: { image }, style: { transparency, cssWidth: 0, cssHeight: 0 } });
  if (!id) return null;
  try {
    const local = await keepImage(image.id, file);
    if (local) toast('The OpenView service on this box (port 3010) did not take it: the image is kept in this browser until it does.', 'info', 7000);
  } catch (err) {
    controller.remove(id);
    toast(`Couldn't copy: ${messageOf(err)}`, 'error');
    return null;
  }
  return id;
}

/** A link to an X post or to an idea becomes its card, over the bar of its time; the chart goes there. */
async function addLink(controller: DrawingController, kind: 'post' | 'idea', link: string): Promise<string | null> {
  try {
    const data = kind === 'post' ? await fetchPost(link) : await fetchIdea(link);
    const id = controller.addContent(kind, { data: { [kind]: data } });
    if (id && !controller.reveal(id)) {
      // TradingView loads the bars of any date it scrolls to; this chart has the ones it has loaded.
      const day = new Date(data.createdAt * 1000).toUTCString().slice(5, 16);
      toast(`The ${kind} is from ${day}, before the bars this chart has loaded: its card stands at that date and shows once the chart reaches back to it (a longer interval, or scrolling back).`, 'info', 9000);
    }
    return id;
  } catch (err) {
    toast(messageOf(err), 'error');
    return null;
  }
}

// ---------------------------------------------------------------------------
// Image dialog
// ---------------------------------------------------------------------------

const ImageDialog: React.FC<{ onConfirm: (file: Blob, transparency: number) => void; onClose: () => void }> = ({ onConfirm, onClose }) => {
  const [file, setFile] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [transparency, setTransparency] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const previewRef = useLatest(preview);

  useEffect(() => () => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
  }, [previewRef]);

  const take = async (next: File | undefined): Promise<void> => {
    if (!next) return;
    setError(null);
    const refuse = (message: string): void => {
      setError(message);
      setFile(null);
      setPreview((old) => {
        if (old) URL.revokeObjectURL(old);
        return null;
      });
    };
    if (!isImage(next.type)) return refuse(IMAGE_INVALID);
    if (next.size > IMAGE_DIALOG_MAX_BYTES) return refuse(`This file is too big. Max size is ${IMAGE_DIALOG_MAX_LABEL}.`);
    setBusy(true);
    try {
      await measureImage(next);
    } catch (err) {
      setBusy(false);
      return refuse(messageOf(err) === IMAGE_TOO_LARGE ? IMAGE_TOO_LARGE : IMAGE_INVALID);
    }
    setBusy(false);
    setFile(next);
    setPreview((old) => {
      if (old) URL.revokeObjectURL(old);
      return URL.createObjectURL(next);
    });
  };

  const submit = (): boolean => {
    if (!file) {
      setError('Image is required');
      return false;
    }
    onConfirm(file, transparency);
    return true;
  };

  return (
    <Modal
      title="Image"
      // A click outside takes what there is, as Ok does, and closes.
      onClose={() => {
        if (file) onConfirm(file, transparency);
        onClose();
      }}
      width={400}
      testId="image-dialog"
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="tv-secondary" data-testid="image-dialog-cancel" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="tv-primary"
            data-testid="image-dialog-ok"
            onClick={() => {
              if (submit()) onClose();
            }}
          >
            Ok
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-4 px-5 pb-1">
        <div
          role="button"
          tabIndex={0}
          data-testid="image-dialog-drop"
          data-over={over || undefined}
          className={cx(
            'relative flex h-[200px] cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-[6px] border border-dashed border-tv-border text-center',
            over && 'border-tv-accent'
          )}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') input.current?.click();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setOver(false);
            void take(e.dataTransfer.files[0]);
          }}
        >
          {busy ? (
            <div className="tv-spinner" />
          ) : preview && !error ? (
            <img src={preview} alt="" data-testid="image-dialog-preview" className="max-h-full max-w-full object-contain" style={{ opacity: (100 - transparency) / 100 }} />
          ) : (
            <>
              <span className={cx('text-[16px]', error ? 'text-tv-down' : 'text-tv-text')} data-testid={error ? 'image-dialog-error' : 'image-dialog-headline'}>
                {error ?? 'Choose image'}
              </span>
              <span className="text-[14px] text-tv-dim">JPG, PNG or WEBP</span>
              <span className="text-[14px] text-tv-dim">Max size {IMAGE_DIALOG_MAX_LABEL}</span>
            </>
          )}
          {over && (
            <div className="absolute inset-0 flex items-center justify-center bg-[rgba(19,19,19,0.85)]">
              <p className="text-[16px] text-tv-text">Drop image here!</p>
            </div>
          )}
          <input
            ref={input}
            type="file"
            accept="image/jpg,image/jpeg,image/png,image/webp"
            className="hidden"
            data-testid="image-dialog-file"
            onChange={(e) => {
              void take(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
        <div className="flex h-[34px] items-center gap-4" data-testid="image-dialog-transparency-row">
          <span className="w-[106px] flex-none text-[14px] text-tv-text">Transparency</span>
          {/* The slider shows opacity, as in the drawings' dialogs; the tool keeps TradingView's transparency. */}
          <OpacitySlider label="Transparency" value={100 - transparency} testId="image-dialog-transparency" onChange={(v) => setTransparency(100 - v)} />
        </div>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// Link dialog (Post, Idea)
// ---------------------------------------------------------------------------

const LinkDialog: React.FC<{ title: string; placeholder: string; onConfirm: (link: string) => void; onClose: () => void }> = ({ title, placeholder, onConfirm, onClose }) => {
  const [value, setValue] = useState('');
  const ok = value.trim().length > 0;
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={400}
      testId="link-dialog"
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="tv-secondary" data-testid="link-dialog-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" form="link-dialog-form" className="tv-primary" disabled={!ok} data-testid="link-dialog-ok">
            Ok
          </button>
        </>
      }
    >
      <form
        id="link-dialog-form"
        className="flex flex-col gap-2 px-5 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          onConfirm(value.trim());
          onClose();
        }}
      >
        <input
          autoFocus
          className="tv-input w-full"
          value={value}
          maxLength={2000}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          data-testid="link-dialog-input"
          onChange={(e) => setValue(e.target.value)}
        />
      </form>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// The chart's paste, drop and the dialogs of the picked tool
// ---------------------------------------------------------------------------

let syncScheduled = false;

export const ChartContent: React.FC<{
  controller: () => DrawingController | null;
  /** The chart element: an image file dropped on it becomes an Image. */
  hostRef: React.RefObject<HTMLDivElement | null>;
  focused: boolean;
  /** The picked drawing tool: Image, Post and Idea open their dialog instead of waiting for a click. */
  tool: string | null;
  /** The dialog was closed: back to the cursor. */
  onDone: () => void;
}> = ({ controller, hostRef, focused, tool, onDone }) => {
  const controllerRef = useLatest(controller);

  useEffect(() => {
    if (syncScheduled) return;
    syncScheduled = true;
    // Images that waited in this browser for the box go up a moment after the page has started.
    window.setTimeout(() => void syncLocalImages(), 4000);
  }, []);

  useEffect(() => {
    if (!focused) return;
    // A wheel click on Linux pastes the primary selection (a paste event follows the press); on the chart a wheel
    // click removes a drawing, as on TradingView, and pastes nothing.
    let middleAt = -Infinity;
    const onDown = (e: PointerEvent): void => {
      if (e.button === 1) middleAt = e.timeStamp;
    };
    const onPaste = (e: ClipboardEvent): void => {
      if (e.timeStamp - middleAt < 1000) {
        e.preventDefault();
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      // A paste into a field, a dialog or a menu is theirs.
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], .tv-menu')) return;
      const c = controllerRef.current();
      const data = e.clipboardData;
      if (!c || !data) return;
      // The clipboard says what is pasted; the key's own paste of the copied drawings is called off.
      c.pasteSeen();
      const image = Array.from(data.files).find((f) => isImage(f.type));
      const text = data.getData('text/plain');
      if (c.copied(text, !!image)) {
        e.preventDefault();
        c.paste();
        return;
      }
      if (image) {
        e.preventDefault();
        void addImage(c, image);
        return;
      }
      const link = text.trim();
      if (!link) return;
      e.preventDefault();
      if (isPostUrl(link)) void addLink(c, 'post', link);
      else if (isIdeaUrl(link)) void addLink(c, 'idea', link);
      else c.addContent('text', { text: text.replace(/\s+$/, '').slice(0, 2000) });
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('paste', onPaste);
    };
  }, [focused, controllerRef]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const onOver = (e: DragEvent): void => {
      // While it is dragged a file shows its kind only.
      if (e.dataTransfer && Array.from(e.dataTransfer.items).some((i) => i.kind === 'file' && isImage(i.type))) e.preventDefault();
    };
    const onDrop = (e: DragEvent): void => {
      const file = Array.from(e.dataTransfer?.files ?? []).find((f) => isImage(f.type));
      const c = controllerRef.current();
      if (!file || !c) return;
      e.preventDefault();
      void addImage(c, file);
    };
    el.addEventListener('dragover', onOver);
    el.addEventListener('drop', onDrop);
    return () => {
      el.removeEventListener('dragover', onOver);
      el.removeEventListener('drop', onDrop);
    };
  }, [hostRef, controllerRef]);

  // In a layout of several charts the dialog belongs to the one that has the focus.
  if (!focused) return null;
  if (tool === 'image') {
    return (
      <ImageDialog
        onClose={onDone}
        onConfirm={(file, transparency) => {
          const c = controllerRef.current();
          if (!c) return;
          void addImage(c, file, transparency).then((id) => {
            if (id) pasteHint('image');
          });
        }}
      />
    );
  }
  if (tool === 'post' || tool === 'idea') {
    const post = tool === 'post';
    return (
      <LinkDialog
        title={post ? 'Post' : 'Idea'}
        placeholder={post ? 'Insert a link to the X post' : 'Insert a link to the idea'}
        onClose={onDone}
        onConfirm={(link) => {
          const c = controllerRef.current();
          // What is not such a link is dropped without a word, as on TradingView.
          if (!c || !(post ? isPostUrl(link) : isIdeaUrl(link))) return;
          void addLink(c, post ? 'post' : 'idea', link).then((id) => {
            if (id) pasteHint(tool);
          });
        }}
      />
    );
  }
  return null;
};
