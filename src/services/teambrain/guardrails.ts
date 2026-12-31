// Local rules from older clients are private suggestions only. Never promote
// a machine-specific choice to all devices without a new member confirmation.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from '../../shared/paths.js';
import { ruleSchema, type SourceRule, type SavedRule } from '../../shared/team-guardrails.js';
import type { TeamBrainConnection } from '../../shared/teambrain.js';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scope = (c: TeamBrainConnection, id: string) => digest([c.teambrainUrl, c.syncUserId, id]);
const file = (c: TeamBrainConnection, id: string) => join(paths.dataDir(), 'teambrain-guardrails', scope(c, id) + '.json');

export function legacySuggestion(c: TeamBrainConnection, id: string): SourceRule | null {
  try {
    return ruleSchema.parse(JSON.parse(readFileSync(file(c, id), 'utf8')).rule);
  } catch {
    return null;
  }
}

export function previewId(c: TeamBrainConnection, id: string, saved: SavedRule | null,
  action: { rule: SourceRule } | { days: number; allowedDays: number; projects: string[] | null }): string {
  return digest([scope(c, id), saved, action]);
}
