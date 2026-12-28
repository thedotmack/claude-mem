// SPDX-License-Identifier: Apache-2.0
import { isPriorDecisionQuery } from '../../sqlite/hybrid-keyword-recall.js';
import { epochMs } from '../../../shared/epoch-ms.js';

interface Candidate {
  created_at_epoch: number;
  type?: string;
  project?: string;
  branch?: string | null;
  facts?: string | null;
  subtitle?: string | null;
  narrative?: string | null;
}

// Only a single unambiguous named setting can own a row's position.
function setting(row: Candidate) {
  if (row.type !== 'decision' || !row.project || typeof row.facts !== 'string') return;
  let facts: unknown;
  try { facts = JSON.parse(row.facts); } catch { return; }
  if (!Array.isArray(facts)) return;
  let found;
  for (const fact of facts) {
    if (typeof fact !== 'string') continue;
    const match = /^([A-Z][A-Z0-9]*_[A-Z0-9_]+)(?:\s+is\s+|\s*=\s*)(-?\d+(?:\.\d+)?)$/.exec(fact.trim());
    if (!match) continue;
    if (found) return;
    found = { key: JSON.stringify([row.project, row.branch ?? null, match[1]]), value: match[2] };
  }
  return found;
}

/** Promote an explicit correction only within its own slots in the fixed fusion window. */
export function preferNumericCorrections<T extends Candidate>(rows: T[], query: string): void {
  if (isPriorDecisionQuery(query) || /\d|\b(?:old|formerly|used to|was|were)\b/i.test(query)) return;
  const first = new Map<string, { index: number; value: string }>();
  for (const [index, row] of rows.entries()) {
    const fact = setting(row);
    if (!fact) continue;
    const prior = first.get(fact.key);
    if (!prior) {
      first.set(fact.key, { index, value: fact.value });
      continue;
    }
    if (prior.value === fact.value || epochMs(row.created_at_epoch) <= epochMs(rows[prior.index].created_at_epoch)) continue;
    const correction = [row.subtitle, row.narrative].join(' ');
    const replaces = /\b(?:replaces|supersedes)\s+(?:the\s+)?(-?\d+(?:\.\d+)?)\b/i.exec(correction);
    if (replaces?.[1] !== prior.value) continue;
    [rows[prior.index], rows[index]] = [row, rows[prior.index]];
    prior.value = fact.value;
  }
}
