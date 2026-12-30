import type { Database } from 'bun:sqlite';
import type { Express, Request } from 'express';
import { z } from 'zod';
import { teamCategories } from '../../shared/team-categories.js';
import { folderCatalogSchema, starterFolders, type FolderCatalog } from '../../shared/team-folder-catalog.js';

const change = z.object({ team_id: z.string().min(1), catalog: folderCatalogSchema }).strict();
type Seat = { id: string; name: string; role: string };
type Membership = Seat & { broadcasting: boolean; projects: string[] | null; follow_folders?: boolean };

/**
 * Mount on the TeamBrain origin behind its normal sync authentication.
 * The resolver looks up a current seat for the authenticated principal,
 * never a user ID or role from the posted document. Use durable storage
 * and the client's canonical origin. Persist follows(candidate) on each
 * membership write (default false), rejecting stale subscriptions with 409.
 * Use effective() for status, delivery and access checks. Keep the existing
 * app, project and recipient checks. Return folder_catalog only once all
 * three paths support it.
 */
export class TeamFolderHost {
  constructor(private db: Database, private origin: string) {
    db.run('CREATE TABLE IF NOT EXISTS team_folder_catalog (team_id TEXT PRIMARY KEY, catalog TEXT NOT NULL)');
  }

  read(teamId: string): FolderCatalog {
    const row = this.db.query('SELECT catalog FROM team_folder_catalog WHERE team_id = ?').get(teamId) as { catalog: string } | null;
    return row ? folderCatalogSchema.parse(JSON.parse(row.catalog)) : { revision: 0, folders: starterFolders };
  }

  /** Use this same effective selection for status and the hub's share checks.
   * A manual selection or a stop clears follow_folders on the membership. */
  effective(team: Membership) {
    const catalog = this.read(team.id);
    const projects = team.broadcasting && team.follow_folders && team.projects?.length
      ? teamCategories(this.origin, { ...team, folderCatalog: catalog }) : team.projects;
    return { ...team, projects, folder_catalog: catalog };
  }

  /** Run on each membership write. Only a complete, current selection can subscribe. */
  follows(team: Membership): boolean {
    if (!team.broadcasting || !team.projects || team.follow_folders !== true) return false;
    const keys = teamCategories(this.origin, { ...team, folderCatalog: this.read(team.id) });
    return team.projects.length === keys.length && keys.every(k => team.projects!.includes(k));
  }

  register(app: Express, seatFor: (req: Request, teamId: string) => Promise<Seat | null>) {
    app.post('/api/teambrain/cli/folders', async (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      try {
        const parsed = change.safeParse(req.body);
        if (!parsed.success) { res.sendStatus(400); return; }
        const { team_id: id, catalog } = parsed.data;
        const seat = await seatFor(req, id);
        if (!seat || seat.id !== id || !['owner', 'admin'].includes(seat.role)) { res.sendStatus(403); return; }
        const saved = this.db.transaction(() => {
          const previous = this.read(id);
          if (catalog.revision !== previous.revision) return null;
          // New IDs are allocated here. A client cannot point a folder at
          // an old or arbitrary project. Renames retain the original key.
          const folders = catalog.folders.map(f => previous.folders.some(old => old.id === f.id)
            ? f : { ...f, id: crypto.randomUUID().replaceAll('-', '') });
          const result = { revision: previous.revision + 1, folders };
          this.db.run('INSERT OR REPLACE INTO team_folder_catalog (team_id, catalog) VALUES (?, ?)', [id, JSON.stringify(result)]);
          return result;
        }).immediate();
        if (!saved) { res.sendStatus(409); return; }
        res.setHeader('X-CMEM-Team-Id', id);
        res.json({ team_id: id, catalog: saved });
      } catch (error) { next(error); }
    });
  }
}
