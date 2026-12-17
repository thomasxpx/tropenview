import React, { useMemo, useState } from 'react';
import { copyText } from '../lib/clipboard';
import { QR_QUIET, qrMatrix, qrPath } from '../lib/qr';
import { formatCode } from '../shared/sync';

/**
 * A person's code, large, with a copy button and the QR of `<site>/?code=<code>` for the phone. Used by the first
 * screen (a code that was just made) and by the menu's "Show my code". It imports nothing of the app's stores: the
 * first screen runs before they are loaded.
 */
export const CodeCard: React.FC<{ code: string; publicUrl: string | null }> = ({ code, publicUrl }) => {
  const here = window.location.origin;
  // On the home network the page has the box's own address; the phone away from home needs the public one.
  const both = !!publicUrl && publicUrl !== here;
  const [where, setWhere] = useState<'public' | 'here'>(both ? 'public' : 'here');
  const [copied, setCopied] = useState(false);
  const base = where === 'public' && publicUrl ? publicUrl : here;
  const link = `${base}/?code=${code}`;
  const matrix = useMemo(() => qrMatrix(link), [link]);
  const size = matrix.length + QR_QUIET * 2;
  const overInternet = where === 'public' ? !!publicUrl : !/^http:\/\/(127\.|localhost|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(here);

  return (
    <div className="flex flex-col items-center" data-testid="code-card">
      <div className="flex items-center gap-3">
        <div className="select-text font-mono text-[44px] font-semibold leading-none tracking-[0.08em] text-white tabular-nums max-md:text-[38px]" data-testid="code-digits" data-code={code}>
          {formatCode(code)}
        </div>
        <button
          type="button"
          className="tv-secondary"
          data-testid="code-copy"
          onClick={() => {
            void copyText(code).then((ok) => {
              setCopied(ok);
              if (ok) window.setTimeout(() => setCopied(false), 2000);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <p className="mt-3 max-w-[340px] text-center text-[13px] leading-relaxed text-tv-muted">
        Keep this code: it opens your charts, drawings, watchlists and alerts on any device. Whoever has it, and an invite link, has them too.
      </p>
      <svg
        className="mt-4 rounded-[6px]"
        width={196}
        height={196}
        viewBox={`0 0 ${size} ${size}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="QR code of the link that signs a phone in with this code"
        data-testid="code-qr"
        data-modules={matrix.length}
        data-link={link}
      >
        <rect width={size} height={size} fill="#ffffff" />
        <path d={qrPath(matrix)} fill="#000000" />
      </svg>
      {both && (
        <div className="mt-3 flex overflow-hidden rounded-[6px] border border-tv-border text-[13px]" role="tablist" aria-label="Address of the QR code">
          {(['public', 'here'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={where === id}
              className={`h-[28px] px-3 ${where === id ? 'bg-tv-active text-white' : 'text-tv-dim hover:bg-tv-hover'}`}
              data-testid={`code-qr-${id}`}
              onClick={() => setWhere(id)}
            >
              {id === 'public' ? 'Anywhere' : 'Home network'}
            </button>
          ))}
        </div>
      )}
      <p className="mt-2 max-w-[340px] text-center text-[12px] leading-relaxed text-tv-muted" data-testid="code-qr-note">
        {overInternet ? 'For the phone: open your invite link on it once, then scan this with its camera.' : 'For the phone on the home network: scan this with its camera.'}
      </p>
    </div>
  );
};
