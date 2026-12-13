'use client';

// A glossary term in a label: a dotted underline that shows the glossary's two lines on hover and on keyboard focus,
// in the shared tooltip style. Within one section (the nearest <section>, .card or [data-term-scope]) only the first
// occurrence of a term is underlined; later ones render as plain text. <Terms> does the same for text the API wrote,
// underlining the glossary terms it contains.
import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { findTerms, GLOSSARY, type GlossaryKey } from '@/lib/glossary';

const SCOPE = 'section, .card, [data-term-scope]';

export function Term({ k, children }: { k: GlossaryKey; children?: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const [on, setOn] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);

  // Underline only the first occurrence of this term in its section.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const off = () => {
      el.removeAttribute('data-term-on');
      setOn(false);
    };
    el.addEventListener('term-off', off);
    const scope = el.closest(SCOPE) ?? document.body;
    const owner = scope.querySelector(`[data-term="${k}"][data-term-on]`);
    // Own the term when no earlier occurrence in the section does; an earlier-mounted later occurrence hands it over.
    if (!owner || owner === el || !(owner.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) {
      if (owner && owner !== el) owner.dispatchEvent(new Event('term-off'));
      el.setAttribute('data-term-on', '');
      setOn(true);
    }
    return () => {
      el.removeEventListener('term-off', off);
      el.removeAttribute('data-term-on');
    };
  }, [k]);

  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const width = 340;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    const above = r.bottom + 140 > window.innerHeight;
    setPos({ left, top: above ? r.top - 6 : r.bottom + 6, above });
  };
  const hide = () => setPos(null);
  const e = GLOSSARY[k];

  return (
    <span
      ref={ref}
      data-term={k}
      className={on ? 'term' : undefined}
      tabIndex={on ? 0 : undefined}
      aria-describedby={on && pos ? id : undefined}
      onMouseEnter={on ? show : undefined}
      onMouseLeave={on ? hide : undefined}
      onFocus={on ? show : undefined}
      onBlur={on ? hide : undefined}
      onKeyDown={on ? (ev) => ev.key === 'Escape' && hide() : undefined}
    >
      {children ?? e.term}
      {on &&
        pos &&
        createPortal(
          <span role="tooltip" id={id} className={`term-tip${pos.above ? ' above' : ''}`} style={{ left: pos.left, top: pos.top }}>
            <b>{e.term}</b>
            <span>{e.what}</span>
            <span className="term-why">{e.why}</span>
          </span>,
          document.body,
        )}
    </span>
  );
}

/** Text written elsewhere (usually by the API) with each glossary term it contains underlined. */
export function Terms({ text }: { text: string | null | undefined }) {
  if (!text) return null;
  const hits = findTerms(text);
  if (!hits.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  hits.forEach((h, i) => {
    if (h.start > at) out.push(<Fragment key={`t${i}`}>{text.slice(at, h.start)}</Fragment>);
    out.push(
      <Term key={`k${i}`} k={h.key}>
        {text.slice(h.start, h.end)}
      </Term>,
    );
    at = h.end;
  });
  if (at < text.length) out.push(<Fragment key="end">{text.slice(at)}</Fragment>);
  return <>{out}</>;
}
