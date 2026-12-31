import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import type { SessionRef } from '../utils/sessions';
import { fetchSessionRecords, sessionFileName, sessionMarkdown } from '../utils/session-markdown';
import { ArrowDownToLineIcon } from './icons';

type Translate = ReturnType<typeof useI18n>['t'];

/** One writer: SaveSessionButton. idle → saving → idle (the file is in the browser's downloads) | failed → saving. */
type SaveState = 'idle' | 'saving' | 'failed';
const SAVE_WORDS: Record<SaveState, (t: Translate) => string> = {
  idle: t => t('Save as Markdown'),
  saving: t => t('Saving…'),
  failed: t => t('Could not save the session. Try again.'),
};

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // The browser reads the address after this task.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Saves the whole session, loaded or not, as one Markdown file. Key it by the session. */
export function SaveSessionButton({ session, title, project }: { session: SessionRef; title: string; project: string | null }) {
  const { t } = useI18n();
  const [state, setState] = useState<SaveState>('idle');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const save = async () => {
    if (state === 'saving') return;
    const controller = new AbortController();
    request.current = controller;
    setState('saving');
    try {
      const records = await fetchSessionRecords(session, controller.signal);
      if (controller.signal.aborted) return;
      download(sessionFileName(title, session), sessionMarkdown({ title, project, session, records }, t));
      setState('idle');
    } catch (error) {
      if (controller.signal.aborted) return;
      controller.abort();
      console.warn('[viewer] Could not save the session:', error);
      setState('failed');
    }
  };
  return (
    <button type="button" className="mem-textbtn mem-session-save" aria-disabled={state === 'saving' || undefined} onClick={save}>
      <ArrowDownToLineIcon size={18} />
      <span aria-live="polite">{SAVE_WORDS[state](t)}</span>
    </button>
  );
}
