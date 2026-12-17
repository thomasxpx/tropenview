/**
 * Keyboard shortcut plumbing, after TradingView's (decoded: chunk 15 module 375349 = key hash, chunk 34737 modules
 * 961481 = hotkey groups and 292788 = `isNativeUIInteraction`).
 *
 * TradingView matches a shortcut on `event.keyCode` with the exact set of modifiers, so a letter shortcut follows the
 * key's label on any layout (AZERTY included) and Alt + H never fires on Ctrl + Alt + H. `Mod` is ⌘ on a Mac and Ctrl
 * elsewhere; OpenView takes either key as Mod on every platform.
 */

export const isMacKeyboard = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');

export const SHIFT = 1024;
export const ALT = 512;
/** Ctrl or ⌘. */
export const MOD = 256;

export const KEY = {
  backspace: 8,
  tab: 9,
  enter: 13,
  esc: 27,
  space: 32,
  end: 35,
  home: 36,
  left: 37,
  up: 38,
  right: 39,
  down: 40,
  del: 46,
  numpadDivide: 111,
  comma: 188,
  period: 190,
  slash: 191,
} as const;

const CODE_KEYS: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  NumpadEnter: 13,
  Escape: 27,
  Space: 32,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
  NumpadDivide: 111,
  Comma: 188,
  Period: 190,
  Slash: 191,
};

/** The key of an event as TradingView's `keyCode`; events without one (some synthetic ones) are read from `code`. */
export function keyCodeOf(e: KeyboardEvent): number {
  if (e.keyCode && e.keyCode !== 229) return e.keyCode;
  const code = e.code || '';
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (code in CODE_KEYS) return CODE_KEYS[code];
  if (e.key && e.key.length === 1) return e.key.toUpperCase().charCodeAt(0);
  return CODE_KEYS[e.key] ?? 0;
}

function modifiersOf(e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }): number {
  return (e.shiftKey ? SHIFT : 0) | (e.altKey ? ALT : 0) | (e.ctrlKey || e.metaKey ? MOD : 0);
}

/** Modifiers + key code, the number TradingView registers a shortcut under (`A` = 65, `ALT + 84` = Alt + T). */
export function hashOf(e: KeyboardEvent): number {
  return modifiersOf(e) | keyCodeOf(e);
}

export const A = (letter: string): number => letter.toUpperCase().charCodeAt(0);

/** A field the user types text into. */
function isTextEditingField(el: Element | null): boolean {
  if (!el) return false;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return ['text', 'email', 'number', 'password', 'search', 'tel', 'url'].includes(type);
  }
  return el.tagName === 'TEXTAREA' || (el as HTMLElement).isContentEditable;
}

/**
 * TradingView's `isNativeUIInteraction`: the key belongs to the element that has the focus (typing in a field, Space on a
 * button, Tab between controls, Ctrl + C on selected text), so no shortcut may take it. Esc and the F keys never do.
 */
export function isNativeUIInteraction(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  if (!target || !target.tagName) return false;
  const key = keyCodeOf(e);
  if (key === KEY.esc || key >>> 4 === 7) return false;
  const mods = modifiersOf(e);
  const text = isTextEditingField(target);
  if (mods === ALT) return ((key === KEY.up || key === KEY.down) && target.tagName === 'SELECT') || text;
  if (mods === ALT + SHIFT) return text;
  if (mods === MOD) {
    if (key === A('c') || (!isMacKeyboard && key === 45)) {
      const selection = target.ownerDocument?.getSelection();
      if (selection && !selection.isCollapsed) return true;
    }
    return text;
  }
  if (mods === MOD + SHIFT) return ((key >= 33 && key <= 40) || key === A('z')) && text;
  if (mods === SHIFT || mods === 0) {
    const doc = target.ownerDocument;
    if (key === KEY.tab) return !(!doc || target === doc.body || target === doc.documentElement);
    const buttonLike =
      target.tagName === 'BUTTON' ||
      (target.tagName === 'INPUT' && ['submit', 'button', 'reset', 'checkbox', 'radio'].includes((target as HTMLInputElement).type));
    return (!buttonLike || key === KEY.enter || key === KEY.space || key === KEY.tab) && ('form' in target || target.isContentEditable);
  }
  return false;
}

/** A dialog or a menu is open: it owns the keyboard, as TradingView's modal hotkey groups do. */
export function overlayOpen(): boolean {
  return !!document.querySelector('[role="dialog"], .tv-menu');
}

/**
 * The chart's own keys (arrows, zoom, moving a drawing) only act while nothing else has the focus: TradingView wants
 * `document.activeElement === document.body`. A focused toolbar button does not use the arrows, so it counts as free too.
 */
export function chartKeysFree(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  if (!target || !target.tagName || target === document.body || target === document.documentElement) return true;
  if (isTextEditingField(target) || target.tagName === 'SELECT' || target.tagName === 'INPUT') return false;
  return !target.closest('[role="listbox"], [role="menu"], [role="slider"], [role="tablist"], [role="dialog"], .tv-menu');
}

/** The character a key press types (TradingView's `keypress` rule for "start typing to search"), or null. */
export function typedChar(e: KeyboardEvent): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (!e.key || e.key.length !== 1 || e.key === ' ') return null;
  const target = e.target as HTMLElement | null;
  if (target && target.tagName && (/^(input|textarea)$/i.test(target.tagName) || target.isContentEditable || target.getAttribute('role') === 'listbox')) return null;
  return e.key;
}
