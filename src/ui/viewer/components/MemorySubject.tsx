import React, { createContext, useContext, type RefObject } from 'react';
import { interpolate, useI18n } from '../../i18n';
import type { MemorySubject, MemorySubjectKind } from '../utils/memory-search';
import { XIcon } from './icons';

type Translate = ReturnType<typeof useI18n>['t'];

/** Shows every memory of a file or concept. Null where the worker cannot search the whole memory: the names stay plain text. */
export const ShowMemorySubject = createContext<((subject: MemorySubject) => void) | null>(null);

const SUBJECT_WORDS: Record<MemorySubjectKind, (t: Translate) => string> = {
  file: t => t('File: {name}'),
  concept: t => t('Concept: {name}'),
};

/** A file or concept in an opened record. */
export function MemorySubjectLink({ subject }: { subject: MemorySubject }) {
  const { t } = useI18n();
  const show = useContext(ShowMemorySubject);
  // The worker reads a comma as the end of a concept's name.
  if (!show || (subject.kind === 'concept' && subject.value.includes(','))) return <>{subject.label}</>;
  return (
    <button type="button" className="mem-subject-link" title={interpolate(t('Show every memory about {name}'), { name: subject.label })}
      onClick={() => show(subject)}>{subject.label}</button>
  );
}

/** The file or concept the timeline is narrowed to, under the toolbar. Pressing it removes it. */
export function MemorySubjectFilter({ subject, buttonRef, onRemove }: {
  subject: MemorySubject; buttonRef: RefObject<HTMLButtonElement | null>; onRemove: () => void;
}) {
  const { t } = useI18n();
  const words = interpolate(SUBJECT_WORDS[subject.kind](t), { name: subject.label });
  return (
    <div className="mem-subject">
      <button ref={buttonRef} type="button" className="mem-btn mem-types-trigger--chosen" title={subject.value}
        aria-label={interpolate(t('Remove filter: {filter}'), { filter: words })} onClick={onRemove}>
        <span>{words}</span><XIcon size={16} />
      </button>
    </div>
  );
}
