'use client';

// "Share as Blink" (PF-11). A Blink shares a saved, tested hypothesis result through the API's Solana Action.
// The preview renders the action's own GET response.
import type { StudyResult } from '@contracts';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { plainError } from '@/lib/provenance';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import { useEngineOffline } from './EngineBoundary';
import { actionUrlOf, httpUrl, isLocalAction, parseAction, type ActionPreview } from '@/lib/blink';
import { savedStudyPath } from '@/lib/rerun';

type Preview = { status: 'loading' } | { status: 'ok'; preview: ActionPreview } | { status: 'error'; error: string };

/** The Blink link of a saved result and a preview of what it displays. */
export function BlinkCard({ blinkUrl, savedPath }: { blinkUrl: string; savedPath?: string | null }) {
  const offline = useEngineOffline();
  const action = actionUrlOf(blinkUrl);
  const openable = httpUrl(blinkUrl);
  const [preview, setPreview] = useState<Preview>({ status: 'loading' });
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    if (offline) return;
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
  }, [action, offline]);

  const copy = () =>
    navigator.clipboard
      .writeText(blinkUrl)
      .then(() => setCopied('Copied the Blink link.'))
      .catch(() => setCopied('The browser refused the clipboard.'));

  return offline ? <button type="button" disabled title={NEEDS_ENGINE}>Open Blink</button> : (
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
              savedPath && b === 'Open in Lattice'
                ? <Link key={b} href={savedPath} prefetch={false} className="blink-button">{b}</Link>
                : <span key={b} className="blink-button">{b}</span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

type Share = { result: StudyResult } & (
  | { status: 'saving' }
  | { status: 'ok'; blinkUrl: string; savedPath: string | null }
  | { status: 'error'; message: string }
);

export function StudyBlinkShare({ result, quiet = false }: { result: StudyResult | null; quiet?: boolean }) {
  const offline = useEngineOffline();
  const [open, setOpen] = useState(false);
  const [share, setShare] = useState<Share | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = share?.result === result ? share : null;

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  async function save() {
    if (!result) return;
    setShare({ result, status: 'saving' });
    try {
      const { blinkUrl, id } = await api.shareStudy(result);
      if (!actionUrlOf(blinkUrl)) throw new Error('The API returned no Solana Action link.');
      setShare({ result, status: 'ok', blinkUrl, savedPath: savedStudyPath(id) });
    } catch (error) {
      setShare({ result, status: 'error', message: plainError(describeError(error)) });
    }
  }

  return (
    <div className="blink-share" ref={box}>
      <button ref={trigger} type="button" className={quiet ? 'quiet-button' : 'action-button'} disabled={offline || !result} title={offline ? NEEDS_ENGINE : undefined} aria-haspopup="dialog" aria-expanded={open && !!result} onClick={() => setOpen((value) => !value)}>
        Share as Blink
      </button>
      {open && result && (
        <div className="blink-pop" role="dialog" aria-label="Share as Blink">
          {current?.status === 'ok' ? <BlinkCard blinkUrl={current.blinkUrl} savedPath={current.savedPath} /> : (
            <>
              {current?.status === 'error' && <p className="small error" role="alert">{current.message}</p>}
              <button type="button" className="btn-primary" onClick={() => void save()} disabled={current?.status === 'saving'}>
                {current?.status === 'saving' ? 'Saving…' : 'Share this result'}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
