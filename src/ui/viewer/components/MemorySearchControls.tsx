import React, { useEffect, useId, useRef, type RefObject } from 'react';
import { useI18n } from '../../i18n';
import {
  LAST_MEMORY_SEARCH_DATE, MEMORY_SEARCH_ORDERS, memorySearchDateBound, type MemorySearchDates, type MemorySearchOrder,
} from '../utils/memory-search';
import { CalendarIcon, SearchIcon, XIcon } from './icons';

export function useMemorySearchKeys(enabled: boolean, query: string, inputRef: RefObject<HTMLInputElement | null>, clear: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const input = inputRef.current;
      const target = event.target;
      if (!input || !(target instanceof HTMLElement) || event.defaultPrevented || event.isComposing
        || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;

      const editable = target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]');
      if (event.key === '/' && !editable) {
        if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
        event.preventDefault();
        input.focus();
        return;
      }

      const results = input.closest('main')?.querySelector('.mem-search-results');
      if (event.key === 'Escape' && query && (target === input || (!editable && results?.contains(target)))) {
        event.preventDefault();
        clear();
        input.focus();
        return;
      }
      if (!results || (target !== input && !target.matches('.mem-record-row'))) return;

      const rows = Array.from(results.querySelectorAll<HTMLButtonElement>('.mem-record-row'));
      if (!rows.length) return;
      const index = rows.findIndex(row => row === target);
      if (event.key === 'Enter') {
        event.preventDefault();
        const row = rows[Math.max(0, index)];
        if (target === input) row.focus();
        if (!event.repeat) row.click();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const next = event.key === 'ArrowDown' ? Math.min(index + 1, rows.length - 1) : index - 1;
        (index === -1 && event.key === 'ArrowUp' ? rows.at(-1) : rows[next] ?? input)?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [enabled, query, inputRef, clear]);
}

export function MemorySearchInput({ supported, inputRef, query, onChange, onClear }: {
  supported: boolean; inputRef: RefObject<HTMLInputElement | null>; query: string; onChange: (query: string) => void; onClear: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const label = supported ? t('Search memory') : t('Find in loaded memories');
  return (
    <div className={`mem-search${supported ? ' mem-search--whole' : ''}`} role={supported ? 'search' : undefined}>
      <label className="mem-search-icon" htmlFor={id}>
        <SearchIcon size={18} />
        <span className="visually-hidden">{label}</span>
      </label>
      <input id={id} ref={inputRef} type="search" value={query} onChange={event => onChange(event.target.value)} placeholder={label}
        aria-keyshortcuts={supported ? '/ Escape' : undefined} />
      {supported && <button type="button" className="mem-search-clear" hidden={!query} aria-label={t('Clear search')} onClick={() => {
        inputRef.current?.focus();
        onClear();
      }}><XIcon size={18} /></button>}
    </div>
  );
}

export function MemorySearchDateFilter({ dates, onChange }: { dates: MemorySearchDates; onChange: (dates: MemorySearchDates) => void }) {
  const { t } = useI18n();
  const panel = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    // Both panel padding and empty space outside can blur a field with no relatedTarget.
    const closeIfOutside = (event: Event) => {
      const details = panel.current;
      const target = event.target;
      if (!details?.open || !(target instanceof Node) || details.contains(target)) return;
      if (event.type === 'mousedown') {
        details.open = false;
        return;
      }
      // A copy fallback can take focus and restore it within the same task.
      queueMicrotask(() => {
        if (document.activeElement === target) details.open = false;
      });
    };
    document.addEventListener('mousedown', closeIfOutside);
    document.addEventListener('focusin', closeIfOutside);
    return () => {
      document.removeEventListener('mousedown', closeIfOutside);
      document.removeEventListener('focusin', closeIfOutside);
    };
  }, []);

  const start = memorySearchDateBound(dates.start, false) ? dates.start : '';
  const end = memorySearchDateBound(dates.end, true) ? dates.end : '';
  return (
    <details ref={panel} className="mem-search-dates" onKeyDown={event => {
      if (event.key !== 'Escape' || !panel.current?.open) return;
      event.preventDefault();
      panel.current.open = false;
      panel.current.querySelector('summary')?.focus();
    }}>
      <summary className={`mem-btn${start || end ? ' mem-types-trigger--chosen' : ''}`} aria-label={t('Date range')}>
        <CalendarIcon size={18} /><span>{t('Date range')}</span>
      </summary>
      <div className="mem-search-date-fields">
        <label>{t('Start date')}<input type="date" value={dates.start} max={end || LAST_MEMORY_SEARCH_DATE}
          aria-invalid={!!dates.start && !start || undefined} onChange={event => {
            const value = event.currentTarget.value;
            const valid = memorySearchDateBound(value, false);
            if (value && !valid) event.currentTarget.reportValidity();
            onChange({ start: value, end: valid && end && value > end ? '' : dates.end });
          }} /></label>
        <label>{t('End date')}<input type="date" value={dates.end} min={start || undefined} max={LAST_MEMORY_SEARCH_DATE}
          aria-invalid={!!dates.end && !end || undefined} onChange={event => {
            const value = event.currentTarget.value;
            const valid = memorySearchDateBound(value, true);
            if (value && !valid) event.currentTarget.reportValidity();
            onChange({ start: valid && start && value < start ? '' : dates.start, end: value });
          }} /></label>
        <button type="button" className="mem-btn" onClick={() => onChange({ start: '', end: '' })}>{t('Clear dates')}</button>
      </div>
    </details>
  );
}

export function MemorySearchToolErrorFilter({ active, onToggle }: { active: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={`mem-btn${active ? ' mem-types-trigger--chosen' : ''}`}
      aria-pressed={active}
      onClick={onToggle}
    >
      {t('Tool errors')}
    </button>
  );
}

const ORDER_WORDS: Record<MemorySearchOrder, (t: (english: string) => string) => string> = {
  best: t => t('Best match'),
  newest: t => t('Most recent'),
};

/** Best match or Most recent, over the results of a search with words. */
export function MemorySearchOrderChoice({ order, onChange }: { order: MemorySearchOrder; onChange: (order: MemorySearchOrder) => void }) {
  const { t } = useI18n();
  return (
    <div className="mem-search-order" role="group" aria-label={t('Order results by')}>
      {MEMORY_SEARCH_ORDERS.map(choice => (
        <button key={choice} type="button" className="mem-search-order-choice" aria-pressed={order === choice}
          onClick={() => onChange(choice)}>{ORDER_WORDS[choice](t)}</button>
      ))}
    </div>
  );
}
