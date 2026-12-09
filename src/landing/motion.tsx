import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether the element is on screen (re-checked as the page scrolls, so loops pause off screen). */
export function useInView<T extends Element>(threshold = 0.3) {
  const ref = useRef<T>(null);
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(!!e?.isIntersecting), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, inView] as const;
}

/**
 * A looping timeline: the step index, advancing after each step's duration while `active`.
 * Reduced motion: stays on `still` (the frame that tells the story best).
 */
export function useSteps(durations: number[], active: boolean, still = durations.length - 1): number {
  const [step, setStep] = useState(0);
  const reduced = reducedMotion();
  useEffect(() => {
    if (!active || reduced) return;
    const id = setTimeout(() => setStep((s) => (s + 1) % durations.length), durations[step]);
    return () => clearTimeout(id);
  }, [active, step, durations, reduced]);
  return reduced ? still : step;
}

/** Text typed out a letter at a time once `on`; empty before. */
export function Typed({ text, on, delay = 0, speed = 38, caret = false, className = '' }: { text: string; on: boolean; delay?: number; speed?: number; caret?: boolean; className?: string }) {
  const [n, setN] = useState(0);
  const reduced = reducedMotion();
  useEffect(() => {
    if (!on) { setN(0); return; }
    if (reduced) { setN(text.length); return; }
    let i = 0;
    let iv: ReturnType<typeof setInterval> | undefined;
    const start = setTimeout(() => { iv = setInterval(() => { i++; setN(i); if (i >= text.length) clearInterval(iv); }, speed); }, delay);
    return () => { clearTimeout(start); clearInterval(iv); };
  }, [on, text, delay, speed, reduced]);
  const typing = on && n < text.length;
  return <span className={`${className} ${caret && typing ? 'caret' : ''}`}>{text.slice(0, n)}</span>;
}

/** A number that counts up to `to` once `on`. */
export function CountUp({ to, on, ms = 1400, format = (n: number) => Math.round(n).toLocaleString('he-IL'), from = 0 }: { to: number; on: boolean; ms?: number; format?: (n: number) => string; from?: number }) {
  const [v, setV] = useState(from);
  const reduced = reducedMotion();
  useEffect(() => {
    if (!on) { setV(from); return; }
    if (reduced) { setV(to); return; }
    let raf = 0;
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      setV(from + (to - from) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [on, to, from, ms, reduced]);
  return <span className="num">{format(v)}</span>;
}

/** Fades and lifts its children in the first time they scroll into view. */
export function Reveal({ children, delay = 0, className = '', as: Tag = 'div' }: { children: ReactNode; delay?: number; className?: string; as?: 'div' | 'section' | 'li' }) {
  const ref = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.15 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <Tag ref={ref as any} className={`rv ${shown ? 'in' : ''} ${className}`} style={{ '--d': `${delay}ms` } as CSSProperties}>
      {children}
    </Tag>
  );
}
