import React from 'react';
import type { Category } from '../utils/category';
import {
  BugIcon, ClipboardListIcon, FileIcon, FileTextIcon, GitCommitIcon, LockIcon, MessageSquareIcon, ScaleIcon, ShieldAlertIcon,
  ShieldIcon, ShuffleIcon, SquarePenIcon,
} from './icons';

/** The tints with their own colour pair, `--color-tone-<tone>` on `--color-tone-<tone>-bg` (viewer-template.html). */
export const TINTED_MARK_TONES = ['green', 'blue', 'purple', 'amber', 'brand'] as const;
/** A mark's tint: one of the shared `mem-mark` tones, or neutral (the plain mark, no tint). */
export const MARK_TONES = [...TINTED_MARK_TONES, 'neutral'] as const;
export type MarkTone = (typeof MARK_TONES)[number];

interface KindLook {
  /** The kind in the reader's language: under a row's title and in the All types menu. */
  words: (t: (english: string) => string) => string;
  tone: MarkTone;
  mark: (props: { size?: number }) => React.ReactElement;
}

/**
 * How each kind of record looks (design pass Phase 11, Codex D17): its words, its tint and its mark, keyed by the one
 * definition of a row's kind (CATEGORY_ORDER in utils/category.ts), so a new kind fails the typecheck until it has all
 * three. The words are literal t() keys, so tests/ui-i18n.test.ts sees each one. Codex's mockup gave Discovery the
 * blue document and Feature the purple pen; the rest follow the same pairing of a Lucide mark and a token tone.
 */
export const KIND_LOOK: Record<Category, KindLook> = {
  prompt: { words: t => t('Prompt'), tone: 'green', mark: MessageSquareIcon },
  summary: { words: t => t('Summary'), tone: 'brand', mark: ClipboardListIcon },
  discovery: { words: t => t('Discovery'), tone: 'blue', mark: FileTextIcon },
  decision: { words: t => t('Decision'), tone: 'green', mark: ScaleIcon },
  bugfix: { words: t => t('Bugfix'), tone: 'amber', mark: BugIcon },
  feature: { words: t => t('Feature'), tone: 'purple', mark: SquarePenIcon },
  refactor: { words: t => t('Refactor'), tone: 'purple', mark: ShuffleIcon },
  change: { words: t => t('Change'), tone: 'blue', mark: GitCommitIcon },
  security_alert: { words: t => t('Security Alert'), tone: 'brand', mark: ShieldAlertIcon },
  security_note: { words: t => t('Security Note'), tone: 'amber', mark: ShieldIcon },
  sensitive: { words: t => t('Sensitive'), tone: 'amber', mark: LockIcon },
  other: { words: t => t('Other'), tone: 'neutral', mark: FileIcon },
};

/** A kind's mark in its tinted square (`mem-mark`); decorative, the kind's words say the same beside it. */
export function KindMark({ kind }: { kind: Category }) {
  const { tone, mark: Mark } = KIND_LOOK[kind];
  return (
    <span className="mem-mark" data-tone={tone === 'neutral' ? undefined : tone} aria-hidden="true">
      <Mark size={18} />
    </span>
  );
}
