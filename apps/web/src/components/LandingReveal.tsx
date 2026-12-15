'use client';

import { useEffect, useRef, type ReactNode } from 'react';

export function LandingReveal({ children, className = '', enabled = true }: {
  children: ReactNode;
  className?: string;
  enabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const view = ref.current;
    if (!view || !enabled || view.dataset.reveal === 'shown' || !('IntersectionObserver' in window)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    view.dataset.reveal = 'waiting';
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      view.dataset.reveal = 'shown';
      observer.disconnect();
    }, { threshold: 0.15 });
    observer.observe(view);
    return () => observer.disconnect();
  }, [enabled]);

  return <div ref={ref} className={`lp-reveal ${className}`}>{children}</div>;
}
