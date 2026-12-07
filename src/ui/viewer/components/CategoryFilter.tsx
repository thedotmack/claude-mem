import React from 'react';
import { useI18n, interpolate } from '../../i18n';
import { CATEGORY_ORDER, type Category } from '../utils/category';
import { kindsByCount } from '../utils/feed-display';
import { formatCount } from '../utils/formatters';
import { MenuButton } from './MenuButton';
import { KIND_LOOK } from './RecordKind';
import { CheckIcon, ChevronDownIcon, ListFilterIcon } from './icons';

interface CategoryFilterProps {
  categoryCounts: Partial<Record<Category, number>>;
  activeCategories: Set<Category>;
  onToggle: (category: Category) => void;
  /** Turns every kind back on ("All types"); without it each active kind is toggled off. */
  onClear?: () => void;
  filteredCount: number;
  totalCount: number;
  totalIsPartial: boolean;
  wholeMemory?: boolean;
}

/** One kind in the menu: checked while chosen; choosing it keeps the menu open, so several can be chosen. */
function KindItem({ checked, onSelect, label, count }: { checked: boolean; onSelect: () => void; label: string; count?: string }) {
  return (
    <button type="button" role="menuitemcheckbox" aria-checked={checked} tabIndex={-1}
      className={`menu-item mem-types-item${checked ? ' menu-item--checked' : ''}`} onClick={onSelect}>
      <span className="menu-item-icon" aria-hidden="true">{checked && <CheckIcon size={16} />}</span>
      <span className="menu-item-label">{label}</span>
      {count !== undefined && <span className="menu-item-hint">{count}</span>}
    </button>
  );
}

/**
 * The All types picker (design pass Phase 11, Codex D17): a button that names what is shown ("All types", one kind's
 * words, or "{count} types") and opens a menu of the kinds with their counts, most rows first. Several kinds can be
 * chosen at once; "All types" at the top clears them. The menu's first line says how many loaded memories match.
 */
export function CategoryFilter({
  categoryCounts,
  activeCategories,
  onToggle,
  onClear,
  filteredCount,
  totalCount,
  totalIsPartial,
  wholeMemory,
}: CategoryFilterProps) {
  const { t } = useI18n();
  // Drawn before the first page arrives too (with only "All types" in it), so the toolbar does not move when it does.
  const presentCategories = wholeMemory ? CATEGORY_ORDER : kindsByCount(categoryCounts, activeCategories);
  const clear = onClear ?? (() => { for (const category of activeCategories) onToggle(category); });
  const total = Object.values(categoryCounts).reduce((sum, count) => sum + (count ?? 0), 0);
  const chosen = [...activeCategories];
  const shown = chosen.length === 0
    ? t('All types')
    : chosen.length === 1
      ? KIND_LOOK[chosen[0]].words(t)
      : interpolate(t('{count} types'), { count: formatCount(chosen.length) });

  return (
    <MenuButton
      label={shown}
      align="end"
      triggerClassName={`mem-btn mem-types-trigger${chosen.length ? ' mem-types-trigger--chosen' : ''}`}
      menuClassName="mem-types-menu"
      icon={<><ListFilterIcon size={18} /><span className="mem-types-value">{shown}</span><ChevronDownIcon size={16} /></>}
    >
      {() => (
        <>
          {!wholeMemory && <p className="mem-types-count" role="presentation">
            {interpolate(t('{filtered} of {total}{suffix}'), {
              filtered: formatCount(filteredCount),
              total: formatCount(totalCount),
              suffix: totalIsPartial ? '+' : '',
            })}
          </p>}
          <KindItem checked={chosen.length === 0} onSelect={clear} label={t('All types')} count={wholeMemory ? undefined : formatCount(total)} />
          {presentCategories.map(category => (
            <KindItem key={category} checked={activeCategories.has(category)} onSelect={() => onToggle(category)}
              label={KIND_LOOK[category].words(t)} count={wholeMemory ? undefined : formatCount(categoryCounts[category] ?? 0)} />
          ))}
        </>
      )}
    </MenuButton>
  );
}
