'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { LandingVerdict } from '@/lib/landingExample';
import { LandingReveal } from './LandingReveal';

interface Claim {
  title: string;
  rows: readonly LandingVerdict[];
  visual: ReactNode;
}

export function LandingExampleCard({ claims }: { claims: readonly Claim[] }) {
  const [active, setActive] = useState(0);
  const [reduce, setReduce] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      setReduce(preference.matches);
      if (preference.matches) setActive(0);
    };
    update();
    preference.addEventListener('change', update);
    return () => preference.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (reduce || hovered || focused || paused) return;
    const next = window.setInterval(() => setActive((current) => (current + 1) % claims.length), 5000);
    return () => window.clearInterval(next);
  }, [claims.length, reduce, hovered, focused, paused]);

  return (
    <section className="lp-example" aria-label="Example verdicts" aria-describedby="lp-attribution"
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <div className="lp-slides">
        {claims.map(({ title, rows, visual }, i) => (
          <div key={title} className="lp-slide" aria-hidden={i !== active} data-active={i === active}>
            <h2>{title}</h2>
            <ul className="lp-verdicts">
              {rows.map(({ label, value, tone }) => (
                <li key={label}>
                  <span>{label}</span>
                  <span className="lp-chip" data-tone={tone}>{value}</span>
                </li>
              ))}
            </ul>
            <LandingReveal enabled={i === active}>{visual}</LandingReveal>
          </div>
        ))}
      </div>
      <button className="lp-motion" type="button" aria-label={paused ? 'Play examples' : 'Pause examples'} onClick={() => setPaused(!paused)}>
        <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {paused ? <path d="m6 4 6 4-6 4Z" /> : <path d="M6 4v8m4-8v8" />}
        </svg>
      </button>
    </section>
  );
}
