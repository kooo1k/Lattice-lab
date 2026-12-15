'use client';

// Command bar (BL-06): type to add a study, change the instrument, run a test or select a range.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { parseCommands, suggestions, type Command, type CommandContext } from '@/lib/command';
import { NEEDS_ENGINE } from '@/lib/engineMode';

const EXAMPLES = ['add rolling beta BTC ~ US10Y_real 60D', 'test granger', 'use ETH', 'range 29 Oct to now', 'remove placebo'];

export function CommandBar({ ctx, onRun, disabled = false }: { ctx: CommandContext; onRun: (cmds: Command[]) => string; disabled?: boolean }) {
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(-1);
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  // The shortcut as this keyboard writes it.
  const [shortcut, setShortcut] = useState('Ctrl K');
  useEffect(() => {
    if (/Mac|iPhone|iPad/.test(navigator.platform)) setShortcut('⌘ K');
  }, []);

  const parsed = useMemo(() => (value.trim() ? parseCommands(value, ctx) : []), [value, ctx]);
  const options = useMemo(() => (value.trim() ? suggestions(value, ctx) : []), [value, ctx]);
  const errors = parsed.filter((c): c is Extract<Command, { kind: 'error' }> => c.kind === 'error');

  // ⌘K / Ctrl+K focuses the bar from anywhere in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!feedback) return;
    const t = setTimeout(() => setFeedback(null), 5000);
    return () => clearTimeout(t);
  }, [feedback]);

  useEffect(() => setActive(-1), [value]);

  const run = (cmds: Command[]) => {
    const text = onRun(cmds);
    setFeedback({ text, error: false });
    setValue('');
  };

  const submit = () => {
    if (active >= 0 && options[active]) {
      const o = options[active];
      // Replace the segment being typed with the chosen study; keep earlier chained commands.
      const earlier = parsed.slice(0, -1);
      const bad = earlier.find((c) => c.kind === 'error');
      if (bad && bad.kind === 'error') return setFeedback({ text: bad.message, error: true });
      return run([...earlier, { kind: 'add', ref: o.ref, label: o.label }]);
    }
    if (!parsed.length) return;
    if (errors.length) return setFeedback({ text: errors.map((e) => e.message).join(' '), error: true });
    run(parsed);
  };

  const open = focused && value.trim().length > 0;
  return (
    <div className="cmdbar-wrap">
      <label className="cmdbar">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="cmd-icon">
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
        <input name="command"
          ref={inputRef}
          role="combobox"
          aria-label="Command bar"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
          placeholder="Search series, studies…"
          disabled={disabled}
          title={disabled ? NEEDS_ENGINE : 'Search a series, or type a command: add rolling beta BTC ~ US10Y_real 60D · test granger'}
          value={value}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setValue(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 120)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => Math.min(options.length - 1, a + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => Math.max(-1, a - 1));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            } else if (e.key === 'Escape') {
              if (value) setValue('');
              else inputRef.current?.blur();
            }
          }}
        />
        <kbd aria-hidden="true">{shortcut}</kbd>
      </label>
      <div className="sr-only" aria-live="polite">
        {feedback?.text ?? ''}
      </div>
      {feedback && !open && <div className={`cmd-feedback mono${feedback.error ? ' error' : ''}`}>{feedback.text}</div>}
      {open && (
        <div className="cmd-pop" role="presentation">
          <div className="cmd-section">Enter will</div>
          {parsed.map((c, i) => (
            <div key={i} className={`cmd-preview mono${c.kind === 'error' ? ' error' : ''}`}>
              {c.kind === 'error' ? c.message : c.label}
            </div>
          ))}
          <ul id={listId} role="listbox" aria-label="Suggestions" className="cmd-options">
            {options.length > 0 && (
              <li role="presentation" className="cmd-section">
                Analyses
              </li>
            )}
            {options.map((o, i) => (
              <li
                key={o.ref.key}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className="cmd-option"
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActive(i)}
                onClick={() => {
                  setActive(i);
                  const earlier = parsed.slice(0, -1);
                  if (earlier.some((c) => c.kind === 'error')) return;
                  run([...earlier, { kind: 'add', ref: o.ref, label: o.label }]);
                }}
              >
                <span>{o.addable.name}</span>
                <span className="kind-tag" data-kind={o.addable.placement}>
                  {o.addable.placement}
                </span>
                <span className="mono dim small cmd-option-label">{o.label}</span>
              </li>
            ))}
          </ul>
          <div className="cmd-help dim small">
            Try: {EXAMPLES.map((x, i) => <code key={x}>{x}{i < EXAMPLES.length - 1 ? ' · ' : ''}</code>)}. Chain commands with “ · ”.
          </div>
        </div>
      )}
    </div>
  );
}
