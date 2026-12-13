'use client';

// "Share as Blink" (PF-11). A Blink shares a saved, tested hypothesis result through the API's Solana Action.
// In the lab the result is already saved; on the workbench the pair is first tested as a claim
// ("<driver> predicts <outcome>") by the real hypothesis run, and that result is what is shared. The preview is
// the action's own GET response: exactly what a Blink client displays.
import type { HypothesisResult } from '@contracts';
import { useEffect, useRef, useState } from 'react';
import { builderFromSpec, labHref } from '@/lib/labSpec';
import { api, describeError } from '@/lib/api';
import { actionUrlOf, httpUrl, isLocalAction, parseAction, type ActionPreview } from '@/lib/blink';
import { VERDICT } from '@/lib/format';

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

type Share = { status: 'idle' } | { status: 'running' } | { status: 'ok'; result: HypothesisResult } | { status: 'error'; error: string };

/** Workbench: test the current pair as a claim, then show its Blink. */
export function BlinkShareButton({ claim, workspaceId, disabled, quiet = false }: { claim: string | null; workspaceId: string; disabled?: boolean; quiet?: boolean }) {
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState<Share>({ status: 'idle' });
  const box = useRef<HTMLDivElement>(null);
  const sharedFor = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // A different model invalidates a shared result.
  useEffect(() => {
    if (sharedFor.current !== claim) setShare({ status: 'idle' });
  }, [claim]);

  const run = async () => {
    if (!claim) return;
    sharedFor.current = claim;
    setShare({ status: 'running' });
    try {
      const spec = await api.parseHypothesis(claim);
      const result = await api.runHypothesis(spec, workspaceId);
      setShare({ status: 'ok', result });
    } catch (e) {
      setShare({ status: 'error', error: describeError(e) });
    }
  };

  const v = share.status === 'ok' ? VERDICT[share.result.overall] : null;
  return (
    <div className="blink-share" ref={box}>
      <button type="button" className={quiet ? 'quiet-button' : 'action-button'} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={disabled || !claim}>
        {quiet && (
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M8 10V2.5M5 5.5l3-3 3 3M3 9v3.5A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V9" />
          </svg>
        )}
        Share as Blink
      </button>
      {open && claim && (
        <div className="blink-pop" role="dialog" aria-label="Share as Blink">
          <p className="small">
            A Blink shares a tested claim. This tests <b>&ldquo;{claim}&rdquo;</b> with the hypothesis battery on this pair, saves the result and shares it.
          </p>
          {share.status === 'idle' && (
            <button type="button" className="btn-primary" onClick={() => void run()}>
              Test and share
            </button>
          )}
          {share.status === 'running' && <p className="small muted">Testing the claim…</p>}
          {share.status === 'error' && (
            <>
              <p className="small error">The claim could not be tested: {share.error}</p>
              <button type="button" className="wb-link" onClick={() => void run()}>
                Retry
              </button>
            </>
          )}
          {share.status === 'ok' && (
            <>
              <p className="small">
                Result: {v ? v.label : share.result.overall.replace(/_/g, ' ')}, {share.result.passed} of {share.result.total} tests pass.{' '}
                <a href={labHref(builderFromSpec(share.result.spec))}>See it in the lab</a>
              </p>
              {share.result.blinkUrl ? <BlinkCard blinkUrl={share.result.blinkUrl} /> : <p className="small error">The API saved the result but returned no Blink link.</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
