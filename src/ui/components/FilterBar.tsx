/**
 * Filter bar — status pills (with pipeline counts) on top, refinement controls
 * (search, match, domain, location, score, recency, fit, sort) below. The Domain
 * vocabulary comes from /api/config; counts from /api/stats. Defaults = the daily
 * triage view; refinements narrow the `new` queue only.
 */
import React, { useRef, useState, useEffect } from 'react';
import { Search, RotateCcw, ChevronDown, X } from 'lucide-react';
import type { AppConfig, Filters, Stats } from '../api.js';
import { JUDGE_VERDICTS } from '../../shared/types.js';
import { cn } from './ui.js';

/** Status pills: value sent to the server ↔ display label. "Active" = the
 *  untriaged queue plus things you're actively tracking. */
const STATUS_PILLS: { value: string; label: string; count: (s: Stats) => number }[] = [
  { value: 'new,interested', label: 'Active', count: (s) => s.new + s.interested },
  { value: 'new', label: 'New', count: (s) => s.new },
  { value: 'interested', label: 'Interested', count: (s) => s.interested },
  { value: 'applied', label: 'Applied', count: (s) => s.applied },
  { value: 'rejected', label: 'Rejected', count: (s) => s.rejected },
  { value: 'dismissed', label: 'Dismissed', count: (s) => s.dismissed },
  { value: 'all', label: 'All', count: (s) => s.total },
];

const CTRL =
  'h-8 rounded-lg border border-line bg-surface-2/60 px-2 text-xs text-ink outline-none transition-colors hover:border-line-strong focus:border-accent';

function DomainPicker({
  cats,
  selected,
  onToggle,
  onClear,
}: {
  cats: string[];
  selected: string[];
  onToggle: (cat: string) => void;
  onClear: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  const label = selected.length === 0 ? 'all' : selected.length === 1 ? selected[0] : `${selected.length} domains`;

  return (
    <div className="relative flex items-center gap-1.5" ref={ref}>
      <span className="text-[11px] font-medium uppercase tracking-wide text-faint">Domain</span>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          CTRL,
          'flex items-center gap-1 pr-1.5',
          selected.length > 0 && 'border-accent/60 text-accent'
        )}
      >
        <span>{label}</span>
        <ChevronDown className={cn('h-3 w-3 transition-transform', open && 'rotate-180')} />
      </button>
      {selected.length > 0 && (
        <button
          type="button"
          onClick={onClear}
          title="Clear domain filter"
          className="text-faint hover:text-ink"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
      {open && (
        <div className="absolute left-0 top-full z-50 mt-1 min-w-[160px] rounded-xl border border-line bg-surface shadow-pop">
          <div className="max-h-64 overflow-y-auto py-1">
            {cats.map((c) => {
              const checked = selected.includes(c);
              return (
                <label
                  key={c}
                  className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs hover:bg-surface-2"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => onToggle(c)}
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span className={checked ? 'text-ink' : 'text-muted'}>{c}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function FilterBar({
  filters,
  onChange,
  defaults,
  vocab,
  stats,
  judgeEnabled,
  verdictFilterEnabled,
}: {
  filters: Filters;
  onChange: (f: Filters) => void;
  defaults: Filters;
  vocab: Pick<AppConfig, 'categories'>;
  stats: Stats | null;
  judgeEnabled: boolean;
  /** show the Fit/verdict filter — judge is on AND a rubric exists */
  verdictFilterEnabled: boolean;
}) {
  const set = (k: keyof Filters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    onChange({ ...filters, [k]: e.target.value });

  // The Domain vocabulary from /api/config is authoritative; only synthesize
  // 'other' when the server returned NO categories at all (no taxonomy loaded yet).
  const cats = vocab.categories.length ? vocab.categories : ['other'];
  const isDefault = JSON.stringify(filters) === JSON.stringify(defaults);

  // Multi-select domain state — derive selected set from the CSV in filters.category
  const selectedCats = filters.category ? filters.category.split(',').filter(Boolean) : [];
  const toggleCat = (cat: string) => {
    const next = selectedCats.includes(cat)
      ? selectedCats.filter((c) => c !== cat)
      : [...selectedCats, cat];
    onChange({ ...filters, category: next.join(',') });
  };

  const Label = ({ children }: { children: React.ReactNode }) => (
    <span className="text-[11px] font-medium uppercase tracking-wide text-faint">{children}</span>
  );

  return (
    <div className="mb-3 space-y-2.5">
      {/* status pills with pipeline counts */}
      <div className="flex flex-wrap items-center gap-1.5">
        {STATUS_PILLS.map((p) => {
          const active = filters.status === p.value;
          const count = stats ? p.count(stats) : undefined;
          return (
            <button
              key={p.value}
              onClick={() => onChange({ ...filters, status: p.value })}
              className={cn(
                'inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all',
                active
                  ? 'bg-accent text-accent-fg shadow-soft'
                  : 'bg-surface-2/60 text-muted ring-1 ring-inset ring-line hover:bg-surface-3 hover:text-ink'
              )}
            >
              {p.label}
              {count !== undefined && (
                <span
                  className={cn(
                    'tnum rounded-full px-1.5 py-px text-[10.5px] font-semibold',
                    active ? 'bg-accent-fg/15 text-accent-fg' : 'bg-surface-3 text-faint'
                  )}
                >
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* refinement controls */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-surface/40 px-3 py-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <input
            value={filters.q}
            onChange={set('q')}
            placeholder="Search company / title / JD…"
            className={cn(CTRL, 'w-60 pl-8 placeholder-faint')}
          />
        </div>

        <label className="flex items-center gap-1.5">
          <Label>Match</Label>
          <select
            value={filters.match}
            onChange={(e) =>
              // a min-score filter would hide every unmatched job (they score 0);
              // switching back to matched restores the default threshold
              onChange({
                ...filters,
                match: e.target.value,
                minScore: e.target.value === 'matched' ? filters.minScore || '30' : '',
              })
            }
            className={CTRL}
          >
            <option value="matched">matched</option>
            <option value="unmatched">unmatched</option>
            <option value="all">all</option>
          </select>
        </label>

        <DomainPicker
          cats={cats}
          selected={selectedCats}
          onToggle={toggleCat}
          onClear={() => onChange({ ...filters, category: '' })}
        />

        <label className="flex items-center gap-1.5">
          <Label>Location</Label>
          <input
            value={filters.location}
            onChange={set('location')}
            placeholder="e.g. remote, london"
            className={cn(CTRL, 'w-36 placeholder-faint')}
          />
        </label>

        <label className="flex items-center gap-1.5">
          <Label>Score ≥</Label>
          <select value={filters.minScore} onChange={set('minScore')} className={CTRL}>
            {['', '30', '50', '70'].map((s) => (
              <option key={s} value={s}>{s || 'any'}</option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1.5">
          <Label>Posted ≤</Label>
          <select value={filters.postedWithin} onChange={set('postedWithin')} className={CTRL}>
            {[
              ['7', '7d'],
              ['14', '14d'],
              ['30', '30d'],
              ['', 'any'],
            ].map(([v, l]) => (
              <option key={v} value={v}>{l}</option>
            ))}
          </select>
        </label>

        {verdictFilterEnabled && (
          <label className="flex items-center gap-1.5">
            <Label>Fit</Label>
            <select value={filters.verdict} onChange={set('verdict')} className={CTRL}>
              <option value="">all</option>
              {JUDGE_VERDICTS.map((v) => (
                <option key={v} value={v}>{v.toLowerCase()}</option>
              ))}
            </select>
          </label>
        )}

        <label className="flex items-center gap-1.5">
          <Label>Sort</Label>
          <select value={filters.sort} onChange={set('sort')} className={CTRL}>
            <option value="score">score</option>
            <option value="date">date</option>
            {judgeEnabled && <option value="verdict">fit</option>}
          </select>
        </label>

        <button
          onClick={() => onChange(defaults)}
          disabled={isDefault}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-faint transition-colors hover:text-ink disabled:opacity-30"
        >
          <RotateCcw className="h-3.5 w-3.5" />
          Reset
        </button>
      </div>
    </div>
  );
}
