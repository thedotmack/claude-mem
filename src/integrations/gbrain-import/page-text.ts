/**
 * The text the observer reads for one GBrain page: a short Markdown document
 * with the title, slug, type, tags, a few frontmatter fields, the compiled
 * truth and the timeline. Capped to the observer's per-field budget with a
 * visible marker, so a huge page cannot crowd out the rest of the batch.
 */
import { OBS_PROMPT_FIELD_MAX_CHARS } from '../../sdk/prompts.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import type { GbrainPage } from './types.js';

export const PAGE_TEXT_MAX_CHARS = OBS_PROMPT_FIELD_MAX_CHARS;
export const TRUNCATED_MARKER = '\n\n[truncated: the rest of this GBrain page was not sent]';

/** Frontmatter fields worth showing; everything else is left out. */
const FRONTMATTER_FIELDS = ['date', 'event_date', 'published', 'status', 'role', 'company', 'organization', 'location', 'url', 'source', 'aliases'];
const MAX_FRONTMATTER_VALUE_CHARS = 300;
const MAX_TAGS = 30;

function oneLine(value: string, max: number): string {
  // Strip private blocks and configured secrets before cutting, so a field cap
  // cannot sever a <private> block from its closing tag or split a secret.
  // Whole code points only: a slice at a UTF-16 code unit can keep half of an
  // emoji, and a lone surrogate makes the provider reject the observation.
  return cutCodePoints(stripMemoryTags(value).replace(/[\r\n]+/g, ' ').trim(), max);
}

function frontmatterValue(value: unknown): string | null {
  if (typeof value === 'string') return oneLine(value, MAX_FRONTMATTER_VALUE_CHARS) || null;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    const parts = value
      .filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
      .map(item => (typeof item === 'string' ? stripMemoryTags(item).replace(/[\r\n]+/g, ' ').trim() : String(item)))
      .filter(Boolean);
    return parts.length > 0 ? oneLine(parts.join(', '), MAX_FRONTMATTER_VALUE_CHARS) || null : null;
  }
  return null;
}

/** Cut by Unicode code point so a character outside the basic plane is not split. */
function cutCodePoints(value: string, max: number, marker = ''): string {
  if (value.length <= max) return value;
  if (max <= 0) return '';
  // Remember the prefix that leaves room for the ASCII marker, but only
  // append it if a further code point actually falls outside the budget.
  let count = 0;
  let end = 0;
  let prefix = 0;
  for (const point of value) {
    if (count >= max) return value.slice(0, prefix) + marker.slice(0, max);
    end += point.length;
    if (++count <= max - marker.length) prefix = end;
  }
  return value;
}

export function formatPageText(page: GbrainPage, maxChars = PAGE_TEXT_MAX_CHARS): string {
  const title = oneLine(page.title, 300) || page.slug;
  const lines = [`# ${title}`, '', `Slug: ${page.slug}`];
  const type = page.type ? oneLine(page.type, 80) : '';
  if (type) lines.push(`Type: ${type}`);
  const tags = page.tags.map(tag => oneLine(tag, 80)).filter(Boolean).slice(0, MAX_TAGS);
  if (tags.length > 0) lines.push(`Tags: ${tags.join(', ')}`);
  for (const field of FRONTMATTER_FIELDS) {
    const value = frontmatterValue(page.frontmatter[field]);
    if (value) lines.push(`${field}: ${value}`);
  }
  const truth = stripMemoryTags(page.compiledTruth);
  const timeline = stripMemoryTags(page.timeline);
  if (truth) lines.push('', '## Compiled truth', '', truth);
  if (timeline) lines.push('', '## Timeline', '', timeline);
  if (!truth && !timeline) lines.push('', '(This page has no body.)');
  const text = stripMemoryTags(lines.join('\n'));
  return cutCodePoints(text, maxChars, TRUNCATED_MARKER);
}

/** True when the page has nothing for the observer to read: no compiled truth and no timeline. */
export function isEmptyPage(page: GbrainPage): boolean {
  return !stripMemoryTags(page.compiledTruth) && !stripMemoryTags(page.timeline);
}
