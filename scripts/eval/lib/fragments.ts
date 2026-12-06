import type { EvalDocument } from './arm.js';

type Fields = Pick<EvalDocument, 'title' | 'subtitle' | 'narrative' | 'facts'> & { text?: string | null };

/** The observation text fragments indexed by Chroma on origin/main. */
export function fieldTexts(doc: Fields): string[] {
  const fragments = [doc.narrative, doc.text].filter((text): text is string => Boolean(text));
  fragments.push(...(doc.facts ?? []).filter(fact => fact.trim().length > 0));
  if (fragments.length) return fragments;

  const title = doc.title.trim();
  const heading = [title === 'Untitled' ? '' : title, doc.subtitle?.trim()].filter(Boolean).join('\n');
  return heading ? [heading] : [];
}
