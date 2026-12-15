'use client';

// "Share as Blink" (PF-11). A Blink shares a saved, tested hypothesis result through the API's Solana Action.
// The preview renders the action's own GET response.
import { useEffect, useState } from 'react';
import { actionUrlOf, httpUrl, isLocalAction, parseAction, type ActionPreview } from '@/lib/blink';

type Preview = { status: 'loading' } | { status: 'ok'; preview: ActionPreview } | { status: 'error'; error: string };

/** The Blink link of a saved result and a preview of what it displays. */
export function BlinkCard({ blinkUrl }: { blinkUrl: string }) {
  const action = actionUrlOf(blinkUrl);
  const openable = httpUrl(blinkUrl);
  const [preview, setPreview] = useState<Preview>({ status: 'loading' });
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (!action) return setPreview({ status: 'error', error: 'The Blink link carries no Solana Action.' });
    let alive = true;
    setPreview({ status: 'loading' });
    fetch(action, { headers: { Accept: 'application/json' } })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        const p = res.ok ? parseAction(body) : null;
        if (!alive) return;
        if (p) setPreview({ status: 'ok', preview: p });
        else setPreview({ status: 'error', error: res.ok ? 'The action did not answer as a Solana Action.' : `The action answered ${res.status}${body?.message ? `: ${body.message}` : ''}.` });
      })
      .catch(() => alive && setPreview({ status: 'error', error: 'The action could not be reached to preview it.' }));
    return () => {
      alive = false;
    };
  }, [action]);

  const copy = () =>
    navigator.clipboard
      .writeText(blinkUrl)
      .then(() => setCopied('Copied the Blink link.'))
      .catch(() => setCopied('The browser refused the clipboard.'));

  return (
    <div className="blink">
      <label className="blink-link">
        <span>Blink link</span>
        <span className="blink-row">
          <input name="blinkUrl" className="mono" readOnly value={blinkUrl} onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="wb-ctl" onClick={copy}>
            Copy
          </button>
          {openable && (
            <a className="wb-ctl" href={openable} target="_blank" rel="noopener noreferrer">
              Open
            </a>
          )}
        </span>
      </label>
      <span className="small dim" aria-live="polite">
        {copied ?? ''}
      </span>
      {isLocalAction(action) && (
        <p className="small blink-note">This link points at a local API, so Blink clients on the web cannot open it yet. It works once the API has a public address.</p>
      )}
      <div className="blink-preview-label small dim">What the Blink shows</div>
      {preview.status === 'loading' && <div className="blink-card small muted">Loading the preview…</div>}
      {preview.status === 'error' && <div className="blink-card small error">{preview.error}</div>}
      {preview.status === 'ok' && (
        <div className="blink-card" aria-label="Blink preview">
          {preview.preview.icon && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="blink-icon" src={preview.preview.icon} alt="" width={48} height={48} />
          )}
          <div className="blink-body">
            <b>{preview.preview.title}</b>
            {preview.preview.description && <p>{preview.preview.description}</p>}
            {preview.preview.buttons.map((b) => (
              <span key={b} className="blink-button">
                {b}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
