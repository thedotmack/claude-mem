import type { Database } from 'bun:sqlite';
import type { Express, Request } from 'express';
import { z } from 'zod';
import { teamCategories } from '../../shared/team-categories.js';
import { folderCatalogSchema, starterFolders, type FolderCatalog } from '../../shared/team-folder-catalog.js';

export const SAFE_TEAM_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const teamIdSchema = z.string().min(1).max(128).regex(SAFE_TEAM_ID_RE);
const change = z.object({ team_id: teamIdSchema, catalog: folderCatalogSchema }).strict();

export type FollowFoldersDecision = 'follow' | 'manual' | 'stale';
export type Seat = { id: string; name: string; role: string; active?: boolean };
export type Membership = Seat & {
  broadcasting: boolean;
  projects: string[] | null;
  follow_folders?: boolean;
  catalog_version?: number;
};

export interface TeamFolderHostOptions {
  /**
   * Invoked inside the same transaction as the catalog write so hosts
   * materialize the updated category `projects` onto every member with
   * `broadcasting = true AND follow_folders = true` (matching cmem.ai's
   * trigger-materialized `teambrain_members.projects` / `teambrain_project_shares`
   * architecture).
   */
  onCatalogSaved?: (event: { teamId: string; catalog: FolderCatalog; projects: string[] }) => void;
}

/**
 * Mount on the TeamBrain origin behind its normal sync authentication.
 * The resolver looks up a current seat for the authenticated principal inside
 * an active team, never trusting a user ID or role from the posted document.
 *
 * On each membership write, run `validateMembershipWrite(candidate)` (or
 * `follows(candidate)`):
 * - `'follow'`: persist `follow_folders = true` with the current catalog's keys.
 * - `'manual'`: persist `follow_folders = false` (manual selection or stop).
 * - `'stale'`: reject with HTTP `409` so stale subscriptions never silently
 *   downgrade or drop out of sync.
 *
 * On each catalog save, materialize the updated `projects` onto subscribed
 * members (`broadcasting = true AND follow_folders = true`) inside the same
 * transaction via `onCatalogSaved` / `materializeForSubscribers` so downstream
 * share-grant triggers, feeds, briefs, search, and Project Access RBAC all read
 * the materialized rows. Return `folder_catalog` only once all paths support it.
 */
export class TeamFolderHost {
  constructor(private db: Database, private origin: string) {
    db.run('CREATE TABLE IF NOT EXISTS team_folder_catalog (team_id TEXT PRIMARY KEY, catalog TEXT NOT NULL)');
  }

  read(teamId: string): FolderCatalog {
    const row = this.db.query('SELECT catalog FROM team_folder_catalog WHERE team_id = ?').get(teamId) as { catalog: string } | null;
    return row ? folderCatalogSchema.parse(JSON.parse(row.catalog)) : { revision: 0, folders: starterFolders };
  }

  /**
   * Attach the current `folder_catalog` to a membership whose `projects` are
   * already materialized (by membership writes and catalog-save sync).
   */
  withCatalog<T extends Membership>(team: T): T & { folder_catalog: FolderCatalog } {
    return { ...team, folder_catalog: this.read(team.id) };
  }

  /**
   * Materialize the current catalog's category keys onto every subscribed
   * member (`broadcasting && follow_folders === true`) of `teamId`, leaving
   * stopped or manually customized members untouched.
   */
  materializeForSubscribers<T extends Membership>(
    members: readonly T[],
    teamId: string,
    catalog: FolderCatalog = this.read(teamId),
  ): T[] {
    const nextProjects = teamCategories(this.origin, { id: teamId, folderCatalog: catalog });
    return members.map(member =>
      member.id === teamId && member.broadcasting && member.follow_folders === true
        ? { ...member, projects: [...nextProjects] }
        : member,
    );
  }

  /**
   * Run on each membership write. Distinguishes:
   * - `'manual'`: caller did not request catalog subscription (`follow_folders !== true`).
   * - `'follow'`: caller requested subscription with the complete, current catalog key set and revision.
   * - `'stale'`: caller requested subscription with a stale `catalog_version`, non-broadcasting state,
   *   or mismatched/partial `projects` list (caller MUST reject with HTTP 409).
   */
  follows(team: Membership): FollowFoldersDecision {
    if (team.follow_folders !== true) return 'manual';
    if (!team.broadcasting || !Array.isArray(team.projects)) return 'stale';
    const catalog = this.read(team.id);
    if (team.catalog_version !== undefined && team.catalog_version !== catalog.revision) return 'stale';
    const keys = teamCategories(this.origin, { id: team.id, folderCatalog: catalog });
    return team.projects.length === keys.length && keys.every(k => team.projects!.includes(k))
      ? 'follow'
      : 'stale';
  }

  /** Convenience wrapper for membership-write handlers enforcing 409 on stale subscriptions. */
  validateMembershipWrite(
    team: Membership,
  ): { ok: true; follow_folders: boolean; projects: string[] | null } | { ok: false; status: 409; error: string } {
    const decision = this.follows(team);
    if (decision === 'stale') {
      return { ok: false, status: 409, error: 'Folder catalog changed; reload before subscribing.' };
    }
    return { ok: true, follow_folders: decision === 'follow', projects: team.projects };
  }

  register(
    app: Express,
    seatFor: (req: Request, teamId: string) => Promise<Seat | null>,
    options: TeamFolderHostOptions = {},
  ) {
    app.post('/api/teambrain/cli/folders', async (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        if (!req.is('application/json')) {
          res.status(415).json({ error: 'Content-Type must be application/json.' });
          return;
        }
        const parsed = change.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: 'Invalid team_id or folder catalog.' });
          return;
        }
        const { team_id: id, catalog } = parsed.data;
        const seat = await seatFor(req, id);
        if (!seat || seat.id !== id || seat.active === false || !['owner', 'admin'].includes(seat.role)) {
          res.status(403).json({ error: 'Only an owner or admin of an active team can edit its folders.' });
          return;
        }
        const saved = this.db.transaction(() => {
          const previous = this.read(id);
          if (catalog.revision !== previous.revision) return null;
          // New IDs are allocated here. A client cannot point a folder at
          // an old or arbitrary project. Renames retain the original key.
          const folders = catalog.folders.map(f => previous.folders.some(old => old.id === f.id)
            ? f : { ...f, id: crypto.randomUUID().replaceAll('-', '') });
          const result: FolderCatalog = { revision: previous.revision + 1, folders };
          this.db.run('INSERT OR REPLACE INTO team_folder_catalog (team_id, catalog) VALUES (?, ?)', [id, JSON.stringify(result)]);
          const projects = teamCategories(this.origin, { id, folderCatalog: result });
          options.onCatalogSaved?.({ teamId: id, catalog: result, projects });
          return result;
        }).immediate();
        if (!saved) {
          res.status(409).json({ error: 'Folder catalog revision conflict.' });
          return;
        }
        res.setHeader('X-CMEM-Team-Id', id);
        res.json({ team_id: id, catalog: saved });
      } catch (error) { next(error); }
    });
  }
}
