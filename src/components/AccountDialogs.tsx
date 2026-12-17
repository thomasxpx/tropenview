import React, { useEffect, useState } from 'react';
import { CodeCard } from '../account/CodeCard';
import { accountCode } from '../services/boxStream';
import { Account, Sync, useSync } from '../services/sync';
import { formatCode } from '../shared/sync';
import { Modal } from './ui';

/** In the megabytes the box counts its 20 MB per code in (2^20 bytes). */
const megabytes = (bytes: number): string => (bytes < 100_000 ? `${Math.max(0.01, bytes / 1_048_576).toFixed(2)} MB` : `${(bytes / 1_048_576).toFixed(1)} MB`);

/**
 * The main menu's "Show my code" and "Switch code…". The first shows the code this browser is signed in with, as
 * the screen that made it did (large, a copy button, the QR for the phone), and what the box keeps under it. The
 * second signs the browser out of it: the next screen asks for another code.
 */
export const AccountDialogs: React.FC<{ open: 'show' | 'switch' | null; onClose: () => void }> = ({ open, onClose }) => {
  const sync = useSync();
  const code = accountCode();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    // What the box keeps is asked when the dialog opens (the setup may have grown since the page loaded).
    if (open === 'show') void Account.refresh();
    if (!open) setLeaving(false);
  }, [open]);
  if (!open || !code) return null;
  const account = sync.account;

  if (open === 'show') {
    const state =
      sync.status === 'offline'
        ? `The box does not answer: ${sync.pending > 0 ? `${sync.pending} ${sync.pending === 1 ? 'change is' : 'changes are'} kept in this browser and sent when it does.` : 'changes are kept in this browser and sent when it does.'}`
        : sync.status === 'saving'
          ? 'Saving the last changes…'
          : 'Everything in this browser is saved under this code.';
    return (
      <Modal title="Your code" onClose={onClose} width={420} testId="code-dialog">
        <div className="px-5 pb-5 pt-1">
          <CodeCard code={code} publicUrl={account?.publicUrl ?? null} />
          <div className="mt-4 border-t border-tv-line pt-3 text-center text-[12px] leading-relaxed text-tv-muted" data-testid="code-usage" data-status={sync.status}>
            {state}
            {account && (
              <>
                <br />
                {account.keys} saved {account.keys === 1 ? 'item' : 'items'}, {megabytes(account.bytes)} of {megabytes(account.limitBytes)}.
              </>
            )}
          </div>
        </div>
      </Modal>
    );
  }
  return (
    <Modal
      title="Switch code?"
      onClose={onClose}
      width={420}
      testId="switch-code-dialog"
      footer={
        <>
          <span className="flex-1" />
          <button type="button" className="tv-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="tv-primary"
            disabled={leaving}
            data-testid="switch-code-ok"
            onClick={() => {
              setLeaving(true);
              void Sync.switchCode();
            }}
          >
            {leaving ? 'Saving…' : 'Switch code'}
          </button>
        </>
      }
    >
      <p className="px-5 pb-2 text-[14px] leading-relaxed text-tv-dim">
        This browser is signed in with code <span className="whitespace-nowrap tabular-nums text-tv-text">{formatCode(code)}</span>. Its setup stays on the box under that code. The next screen asks for another code,
        or makes a new one, and loads that code&apos;s setup here.
      </p>
    </Modal>
  );
};
