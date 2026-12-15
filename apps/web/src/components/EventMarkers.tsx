'use client';

// VW-07 event markers: the release calendar loaded once per page, a toggle per event type, and the markers themselves
// for SVG charts (<SvgEventMarks>) and for the canvas charts (<EventOverlay>, positioned by the chart's own time
// scale). Hover or focus a marker for the event type, the release date and time in UTC and New York, and the source.
import { useEffect, useId, useMemo, useState } from 'react';
import type { Provenance } from '@contracts';
import { createPortal } from 'react-dom';
import { api, type MacroEvent } from '@/lib/api';
import { cachePerEngine } from '@/lib/engineMode';
import { EVENT_NAME, EVENT_SHORT, EVENT_TYPES, sourceWords, type EventType } from '@/lib/events';
import { formatClock, formatDay } from '@/lib/time';
import { RELEASE_STUDY_ID, releaseStudyReachable, showReleaseStudy } from './MacroStudies';
import { useReportProvenance } from './ProvenanceProvider';

const calendarFor = cachePerEngine(() => ({ pending: null as Promise<MacroEvent[]> | null, provenance: [] as Provenance[] }));

/** The API's release calendar (every type), loaded once per page; null while loading or when it did not load. */
export function useMacroEvents(): MacroEvent[] | null {
  const [ev, setEv] = useState<MacroEvent[] | null>(null);
  useEffect(() => {
    let live = true;
    const calendar = calendarFor();
    (calendar.pending ??= api.events().then((r) => {
      calendar.provenance = r.provenance ?? [];
      return r.events;
    }))
      .then((v) => live && setEv(v))
      .catch(() => {
        calendar.pending = null;
      });
    return () => {
      live = false;
    };
  }, []);
  return ev;
}

/** Which event types a chart shows; dense charts start with none, the macro panes with all. */
export function useEventToggles(defaultOn: boolean): [Set<string>, (t: EventType) => void] {
  const [on, setOn] = useState<Set<string>>(() => new Set(defaultOn ? EVENT_TYPES : []));
  const toggle = (t: EventType) =>
    setOn((s) => {
      const n = new Set(s);
      if (n.has(t)) n.delete(t);
      else n.add(t);
      return n;
    });
  return [on, toggle];
}

export function EventToggles({ on, toggle }: { on: ReadonlySet<string>; toggle: (t: EventType) => void }) {
  // The release dates are FRED's (and published schedules'): credit them while any markers are drawn.
  const id = useId();
  const provenance = calendarFor().provenance;
  const groups = useMemo(() => (on.size ? [{ usedBy: 'Macro release markers', provenance }] : []), [on, provenance]);
  useReportProvenance(`events${id}`, groups);
  return (
    <span className="ev-toggles" role="group" aria-label="Macro releases on the chart">
      <span className="dim">Releases</span>
      {EVENT_TYPES.map((t) => (
        <button key={t} type="button" className={`ev-toggle ev-${t}`} aria-pressed={on.has(t)} onClick={() => toggle(t)}>
          {EVENT_NAME[t]}
        </button>
      ))}
    </span>
  );
}

function EventTip({ e, x, y }: { e: MacroEvent; x: number; y: number }) {
  const linked = document.getElementById(RELEASE_STUDY_ID) != null || releaseStudyReachable();
  return createPortal(
    <span role="tooltip" className="term-tip ev-tip" style={{ left: Math.max(8, Math.min(x, window.innerWidth - 300)), top: y }}>
      <b>
        {EVENT_NAME[e.type as EventType] ?? e.type} · {e.name}
      </b>
      <span>
        {formatDay(e.timestamp, false)} · {formatClock(e.timestamp)} · {e.releaseTimeEt} New York{e.scheduled ? ' · scheduled' : ''}
      </span>
      <span className="term-why">Source: {sourceWords(e.source)}</span>
      {linked && <span className="term-why">Click for the average move around {EVENT_NAME[e.type as EventType] ?? e.type} releases.</span>}
    </span>,
    document.body,
  );
}

/** Minimum gap between two labels, in px; closer markers keep their line but not their label. */
const LABEL_GAP = 34;

/** Markers inside an SVG chart: a dashed line from `top` to `bottom` at each event's bar, labelled where there is room. */
export function SvgEventMarks({ items, x, top, bottom }: { items: { e: MacroEvent; t: number }[]; x: (tMs: number) => number; top: number; bottom: number }) {
  const [tip, setTip] = useState<{ e: MacroEvent; x: number; y: number } | null>(null);
  let lastLabel = -Infinity;
  const show = (e: MacroEvent, el: Element) => {
    const r = el.getBoundingClientRect();
    setTip({ e, x: r.left, y: r.top + 14 });
  };
  return (
    <g className="ev-marks">
      {items.map(({ e, t }) => {
        const px = x(t);
        const labelled = px - lastLabel >= LABEL_GAP;
        if (labelled) lastLabel = px;
        return (
          <g
            key={e.id}
            className={`ev-mark ev-${e.type}`}
            tabIndex={0}
            role="img"
            aria-label={`${EVENT_NAME[e.type as EventType] ?? e.type} release, ${formatDay(e.timestamp, false)}`}
            onMouseEnter={(ev) => show(e, ev.currentTarget)}
            onMouseLeave={() => setTip(null)}
            onFocus={(ev) => show(e, ev.currentTarget)}
            onBlur={() => setTip(null)}
            onClick={() => showReleaseStudy(e.type)}
            onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && showReleaseStudy(e.type) && ev.preventDefault()}
          >
            <line x1={px} x2={px} y1={top} y2={bottom} className="ev-line" />
            <rect x={px - 4} y={top} width={8} height={bottom - top} className="ev-hit" />
            {labelled && (
              <text x={px + 3} y={top + 9} className="ev-label">
                {EVENT_SHORT[e.type as EventType] ?? e.type}
              </text>
            )}
          </g>
        );
      })}
      {tip && <EventTip {...tip} />}
    </g>
  );
}

/** Markers over a canvas chart: positioned in px by the caller from the chart's own time scale. */
export function EventOverlay({ items }: { items: { e: MacroEvent; x: number }[] }) {
  const [tip, setTip] = useState<{ e: MacroEvent; x: number; y: number } | null>(null);
  let lastLabel = -Infinity;
  const show = (e: MacroEvent, el: Element) => {
    const r = el.getBoundingClientRect();
    setTip({ e, x: r.left, y: r.bottom + 4 });
  };
  return (
    <div className="ev-overlay" aria-hidden={items.length === 0}>
      {items.map(({ e, x }) => {
        const labelled = x - lastLabel >= LABEL_GAP;
        if (labelled) lastLabel = x;
        return (
          <span key={e.id} className={`ev-o ev-${e.type}`} style={{ left: x }}>
            <span className="ev-o-line" />
            <span
              className={`ev-o-chip${labelled ? '' : ' bare'}`}
              tabIndex={0}
              role="img"
              aria-label={`${EVENT_NAME[e.type as EventType] ?? e.type} release, ${formatDay(e.timestamp, false)}`}
              onMouseEnter={(ev) => show(e, ev.currentTarget)}
              onMouseLeave={() => setTip(null)}
              onFocus={(ev) => show(e, ev.currentTarget)}
              onBlur={() => setTip(null)}
              onClick={() => showReleaseStudy(e.type)}
              onKeyDown={(ev) => (ev.key === 'Enter' || ev.key === ' ') && showReleaseStudy(e.type) && ev.preventDefault()}
            >
              {labelled ? (EVENT_SHORT[e.type as EventType] ?? e.type) : ''}
            </span>
          </span>
        );
      })}
      {tip && <EventTip {...tip} />}
    </div>
  );
}
