import { createHash } from 'node:crypto';
import type { TeamBrainTeamRef } from './teambrain.js';

// Each category needs its own first segment because the hub folds slashes.
// A catalog can supply stable IDs, never a local project name or path.
export function teamCategories(origin: string, team: TeamBrainTeamRef & {
  folderCatalog?: { folders: { id: string }[] };
}): string[] {
  const id = createHash('sha256').update(JSON.stringify([origin, team.id])).digest('hex').slice(0, 16);
  const slug = team.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32).replace(/^-|-$/g, '') || 'team';
  const folders = team.folderCatalog?.folders.map(folder => folder.id)
    ?? ['decisions', 'product', 'engineering', 'customers', 'growth', 'operations'];
  return folders.map(folder => `tb-${id}-${slug}-${folder}`);
}
