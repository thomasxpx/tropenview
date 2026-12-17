import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Account, type AccountInfo, type BootUi } from '../services/sync';
import { formatCode, parseCode } from '../shared/sync';
import { CodeCard } from './CodeCard';

/**
 * What a browser shows before the app: "Enter your code" or "Create a new code", the code that was just made, the
 * choice between this browser's own setup and the code's, and a line while the setup loads. The app's own modules
 * are not loaded yet (they read localStorage when they are, and the setup must be in it first), so this screen
 * uses only the page's style sheet.
 */

type Screen =
  | { kind: 'idle' }
  | { kind: 'progress'; text: string }
  | { kind: 'code'; message?: string; prefill?: string; replaces?: string | null; done: (out: { code: string; account: AccountInfo; created: boolean }) => void }
  | { kind: 'merge'; code: string; accountKeys: number; localKeys: number; created: boolean; done: (choice: 'upload' | 'load') => void }
  | { kind: 'retry'; code: string; done: () => void };

let screen: Screen = { kind: 'idle' };
const listeners = new Set<() => void>();
const show = (next: Screen): void => {
  screen = next;
  listeners.forEach((l) => l());
};
let progressTimer: number | null = null;

/** A question on this screen. Its answer takes the question off the screen: what comes next is the app, or a line while the setup loads. */
function ask<T>(make: (done: (value: T) => void) => Screen): Promise<T> {
  return new Promise((resolve) =>
    show(
      make((value) => {
        show({ kind: 'idle' });
        resolve(value);
      })
    )
  );
}

/** The start-up's questions (services/sync.ts `boot`), answered on this screen. */
export const gateUi: BootUi = {
  askCode: (options) => ask((done) => ({ kind: 'code', ...options, done })),
  askMerge: (options) => ask((done) => ({ kind: 'merge', ...options, done })),
  askRetry: (options) => ask<void>((done) => ({ kind: 'retry', ...options, done: () => done() })),
  progress: (text) => {
    if (progressTimer !== null) window.clearTimeout(progressTimer);
    progressTimer = null;
    if (text === null) {
      if (screen.kind === 'progress') show({ kind: 'idle' });
      return;
    }
    // Only when it takes a moment: a setup that loads at once shows nothing.
    progressTimer = window.setTimeout(() => {
      progressTimer = null;
      if (screen.kind === 'idle') show({ kind: 'progress', text });
    }, 400);
  },
};

/** A code inside a sentence or on a button: its two halves stay on one line. */
const Code: React.FC<{ code: string }> = ({ code }) => <span className="whitespace-nowrap tabular-nums">{formatCode(code)}</span>;

const Card: React.FC<{ title: string; testId: string; children: React.ReactNode }> = ({ title, testId, children }) => (
  <div className="fixed inset-0 z-[90] flex items-center justify-center overflow-y-auto bg-tv-bg p-4 select-none" data-testid="account-gate">
    <div className="tv-dialog w-full max-w-[420px] rounded-[10px] border border-tv-border bg-tv-panel px-6 py-6 max-md:px-5" role="dialog" aria-label={title} data-testid={testId}>
      <div className="text-[20px] font-bold tracking-tight text-white">OpenView</div>
      <h1 className="mt-3 text-[18px] font-semibold leading-snug text-tv-text">{title}</h1>
      {children}
    </div>
  </div>
);

const CodeScreen: React.FC<{ state: Extract<Screen, { kind: 'code' }> }> = ({ state }) => {
  const [value, setValue] = useState(state.prefill ? formatCode(state.prefill) : '');
  const [busy, setBusy] = useState<'enter' | 'create' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ code: string; account: AccountInfo } | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    input.current?.focus();
  }, []);

  const enter = async () => {
    if (busy) return;
    const code = parseCode(value);
    if (!code) {
      setError('A code is six digits.');
      return;
    }
    setBusy('enter');
    setError(null);
    const out = await Account.enter(code);
    setBusy(null);
    if (!out.ok) {
      setError(out.error);
      return;
    }
    state.done({ code, account: out.value.account, created: false });
  };
  const create = async () => {
    if (busy) return;
    setBusy('create');
    setError(null);
    const out = await Account.create();
    setBusy(null);
    if (!out.ok) {
      setError(out.error);
      return;
    }
    setMade(out.value);
  };

  if (made) {
    return (
      <Card title="This is your code" testId="account-created">
        <div className="mt-5">
          <CodeCard code={made.code} publicUrl={made.account.publicUrl} />
        </div>
        <button type="button" className="tv-primary mt-5 w-full" data-testid="account-continue" onClick={() => state.done({ code: made.code, account: made.account, created: true })}>
          I have noted it: open OpenView
        </button>
      </Card>
    );
  }
  return (
    <Card title="Enter your code" testId="account-code">
      {state.message && (
        <p className="mt-2 text-[13px] leading-relaxed text-[#f7a600]" data-testid="account-message">
          {state.message}
        </p>
      )}
      {state.replaces && (
        <p className="mt-2 text-[13px] leading-relaxed text-tv-muted" data-testid="account-replaces">
          This browser is signed in with code <Code code={state.replaces} />. Entering another code signs it out of that one.
        </p>
      )}
      <p className="mt-2 text-[13px] leading-relaxed text-tv-muted">Your code loads your charts, drawings, watchlists and alerts on this device.</p>
      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void enter();
        }}
      >
        <input
          ref={input}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          maxLength={9}
          placeholder="123 456"
          aria-label="Your code"
          className="tv-input select-text text-center font-mono !text-[20px] tracking-[0.12em] tabular-nums"
          style={{ height: 44 }}
          value={value}
          data-testid="account-code-input"
          onChange={(e) => {
            setValue(e.target.value.replace(/[^\d\s-]/g, ''));
            setError(null);
          }}
        />
        <button type="submit" className="tv-primary flex-none" style={{ height: 44 }} disabled={busy !== null || !value.trim()} data-testid="account-enter">
          {busy === 'enter' ? 'Checking…' : 'Enter'}
        </button>
      </form>
      {error && (
        <div className="mt-2 text-[13px] leading-snug text-tv-down" role="alert" data-testid="account-error">
          {error}
        </div>
      )}
      <div className="mt-5 flex items-center gap-3 text-[12px] uppercase tracking-[0.4px] text-tv-faint">
        <span className="h-px flex-1 bg-tv-border" />
        or
        <span className="h-px flex-1 bg-tv-border" />
      </div>
      <button type="button" className="tv-secondary mt-4 w-full" disabled={busy !== null} data-testid="account-create" onClick={() => void create()}>
        {busy === 'create' ? 'Drawing a code…' : 'Create a new code'}
      </button>
      <p className="mt-2 text-[12px] leading-relaxed text-tv-muted">New here? OpenView draws a free six digit code for you.</p>
    </Card>
  );
};

const MergeScreen: React.FC<{ state: Extract<Screen, { kind: 'merge' }> }> = ({ state }) => {
  const code = <Code code={state.code} />;
  const [confirm, setConfirm] = useState(false);
  return (
    <Card title="This browser already has a setup" testId="account-merge">
      <p className="mt-2 text-[13px] leading-relaxed text-tv-muted" data-testid="account-merge-text">
        Charts, drawings, watchlists and settings are saved in this browser ({state.localKeys} saved items).{' '}
        Code {code} {state.accountKeys > 0 ? `has a setup of its own on the box (${state.accountKeys} items).` : 'has nothing on the box yet.'}
      </p>
      <button type="button" className="tv-primary mt-4 w-full !h-auto min-h-[34px] whitespace-normal py-2 leading-snug" data-testid="account-upload" onClick={() => state.done('upload')}>
        {/* One child: the button lays its children out side by side. */}
        <span>Upload this browser&apos;s setup to code {code}</span>
      </button>
      <p className="mt-1.5 text-[12px] leading-relaxed text-tv-muted">
        {state.accountKeys > 0 ? 'Nothing here is lost. Where both have the same item (a symbol\'s drawings, a watchlist), this browser\'s replaces the code\'s.' : 'Nothing here is lost: it follows the code to your other devices.'}
      </p>
      {!confirm ? (
        <button type="button" className="tv-secondary mt-4 w-full !h-auto min-h-[34px] whitespace-normal py-2 leading-snug" data-testid="account-load" onClick={() => setConfirm(true)}>
          {state.accountKeys > 0 ? <span>Load the setup of code {code} instead</span> : 'Start with an empty setup instead'}
        </button>
      ) : (
        <div className="mt-4 rounded-[8px] border border-tv-border p-3" data-testid="account-load-confirm">
          <p className="text-[13px] leading-relaxed text-tv-dim">This browser&apos;s own setup is replaced on this device. Sure?</p>
          <div className="mt-2 flex gap-2">
            <button type="button" className="tv-secondary flex-1" onClick={() => setConfirm(false)}>
              Back
            </button>
            <button type="button" className="tv-primary tv-danger flex-1" data-testid="account-load-yes" onClick={() => state.done('load')}>
              Replace it
            </button>
          </div>
        </div>
      )}
    </Card>
  );
};

export const AccountGate: React.FC = () => {
  const state = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => screen
  );
  if (state.kind === 'idle') return null;
  if (state.kind === 'progress') {
    return (
      <div className="fixed inset-0 z-[90] flex items-center justify-center bg-tv-bg text-[14px] text-tv-muted" data-testid="account-progress">
        {state.text}
      </div>
    );
  }
  if (state.kind === 'code') return <CodeScreen key="code" state={state} />;
  if (state.kind === 'merge') return <MergeScreen state={state} />;
  return (
    <Card title="The OpenView box does not answer" testId="account-retry">
      <p className="mt-2 text-[13px] leading-relaxed text-tv-muted">The setup of code <Code code={state.code} /> could not be loaded. Check the connection, then try again.</p>
      <button type="button" className="tv-primary mt-4 w-full" data-testid="account-retry-button" onClick={() => state.done()}>
        Try again
      </button>
    </Card>
  );
};
