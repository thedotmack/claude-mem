/**
 * The text the observer reads for one GBrain page: a short Markdown document
 * with the title, slug, type, tags, a few frontmatter fields, the compiled
 * truth and the timeline. Capped to the observer's per-field budget with a
 * visible marker, so a huge page cannot crowd out the rest of the batch.
 */
import { OBS_PROMPT_FIELD_MAX_CHARS } from '../../sdk/prompts.js';
import type { GbrainPage } from './types.js';

export const PAGE_TEXT_MAX_CHARS = OBS_PROMPT_FIELD_MAX_CHARS;
export const TRUNCATED_MARKER = '\n\n[truncated: the rest of this GBrain page was not sent]';

/** Frontmatter fields worth showing; everything else is left out. */
const FRONTMATTER_FIELDS = ['date', 'event_date', 'published', 'status', 'role', 'company', 'organization', 'location', 'url', 'source', 'aliases'];
const MAX_FRONTMATTER_VALUE_CHARS = 300;
const MAX_TAGS = 30;

function oneLine(value: string, max: number): string {
  // Whole code points only: a slice at a UTF-16 code unit can keep half of an
  // emoji, and a lone surrogate makes the provider reject the observation.
  return cutCodePoints(value.replace(/[\r\n]+/g, ' ').trim(), max);
}

function frontmatterValue(value: unknown): string | null {
  if (typeof value === 'string') return oneLine(value, MAX_FRONTMATTER_VALUE_CHARS) || null;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    const parts = value.filter((item): item is string | number => typeof item === 'string' || typeof item === 'number').map(String);
    return parts.length > 0 ? oneLine(parts.join(', '), MAX_FRONTMATTER_VALUE_CHARS) : null;
  }
  return null;
}

/** Cut by Unicode code point so a character outside the basic plane is not split. */
function cutCodePoints(value: string, max: number): string {
  const points = Array.from(value);
  return points.length <= max ? value : points.slice(0, max).join('');
}

export function formatPageText(page: GbrainPage, maxChars = PAGE_TEXT_MAX_CHARS): string {
  const title = oneLine(page.title, 300) || page.slug;
  const lines = [`# ${title}`, '', `Slug: ${page.slug}`];
  if (page.type) lines.push(`Type: ${oneLine(page.type, 80)}`);
  const tags = page.tags.map(tag => oneLine(tag, 80)).filter(Boolean).slice(0, MAX_TAGS);
  if (tags.length > 0) lines.push(`Tags: ${tags.join(', ')}`);
  for (const field of FRONTMATTER_FIELDS) {
    const value = frontmatterValue(page.frontmatter[field]);
    if (value) lines.push(`${field}: ${value}`);
  }
  const truth = page.compiledTruth.trim();
  const timeline = page.timeline.trim();
  if (truth) lines.push('', '## Compiled truth', '', truth);
  if (timeline) lines.push('', '## Timeline', '', timeline);
  if (!truth && !timeline) lines.push('', '(This page has no body.)');
  const text = lines.join('\n');
  if (Array.from(text).length <= maxChars) return text;
  return cutCodePoints(text, Math.max(0, maxChars - TRUNCATED_MARKER.length)) + TRUNCATED_MARKER;
}

/** True when the page has nothing for the observer to read: no compiled truth and no timeline. */
export function isEmptyPage(page: GbrainPage): boolean {
  return !page.compiledTruth.trim() && !page.timeline.trim();
}
