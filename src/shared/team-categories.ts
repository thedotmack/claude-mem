import { createHash } from 'node:crypto';
import { starterFolders } from './team-folder-catalog.js';
import type { TeamBrainTeamRef } from './teambrain.js';

export interface TeamCategoryFolder {
  id: string;
  key: string;
  name: string;
}

const STARTER_NAME_BY_ID = new Map(starterFolders.map(folder => [folder.id, folder.name]));
const CATEGORY_KEY_RE = /^tb-[a-f0-9]{16}-([a-z0-9]+)$/;

// Each category needs its own first segment because the hub folds slashes.
// Keys derive only from immutable origin + team.id + folder.id so renaming
// a team never orphans existing shares or auto-filed observations.
export function teamCategoryFolders(origin: string, team: Pick<TeamBrainTeamRef, 'id'> & {
  name?: string;
  folderCatalog?: { folders: { id: string; name: string }[] };
}): TeamCategoryFolder[] {
  const id = createHash('sha256').update(JSON.stringify([origin, team.id])).digest('hex').slice(0, 16);
  const folders = team.folderCatalog?.folders ?? starterFolders;
  return folders.map(folder => ({ id: folder.id, key: `tb-${id}-${folder.id}`, name: folder.name }));
}

export function teamCategories(origin: string, team: Pick<TeamBrainTeamRef, 'id'> & {
  name?: string;
  folderCatalog?: { folders: { id: string; name?: string }[] };
}): string[] {
  const id = createHash('sha256').update(JSON.stringify([origin, team.id])).digest('hex').slice(0, 16);
  const folders = team.folderCatalog?.folders.map(folder => folder.id)
    ?? starterFolders.map(folder => folder.id);
  return folders.map(folder => `tb-${id}-${folder}`);
}

/** Human name for a managed team folder key (`tb-<hash>-<id>`), or null for ordinary projects. */
export function categoryFolderName(
  key: string,
  catalog?: { folders: readonly { id: string; name: string }[] },
): string | null {
  const match = CATEGORY_KEY_RE.exec(key);
  if (!match) return null;
  const folderId = match[1];
  const fromCatalog = catalog?.folders.find(folder => folder.id === folderId)?.name;
  if (fromCatalog) return fromCatalog;
  const starter = STARTER_NAME_BY_ID.get(folderId);
  if (starter) return starter;
  return folderId.charAt(0).toUpperCase() + folderId.slice(1);
}
