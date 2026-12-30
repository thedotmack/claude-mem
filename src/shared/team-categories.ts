import { createHash } from 'node:crypto';
import type { TeamBrainTeamRef } from './teambrain.js';

// Each category needs its own first segment because the hub folds slashes.
// Keys derive only from immutable origin + team.id + folder.id so renaming
// a team never orphans existing shares or auto-filed observations.
export function teamCategories(origin: string, team: Pick<TeamBrainTeamRef, 'id'> & {
  name?: string;
  folderCatalog?: { folders: { id: string }[] };
}): string[] {
  const id = createHash('sha256').update(JSON.stringify([origin, team.id])).digest('hex').slice(0, 16);
  const folders = team.folderCatalog?.folders.map(folder => folder.id)
    ?? ['decisions', 'product', 'engineering', 'customers', 'growth', 'operations'];
  return folders.map(folder => `tb-${id}-${folder}`);
}
