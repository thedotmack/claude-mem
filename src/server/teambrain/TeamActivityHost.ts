import type { Express, Request } from 'express';
import { activitySchema, activityTeamId, managesTeam, type ActivityMember } from '../../shared/team-activity.js';
import { TEAM_ID_HEADER } from '../../shared/teambrain.js';

interface Seat {
  teamId: string;
  memberId: string;
  role: string;
}

interface Snapshot {
  teamId: string;
  viewerId: string;
  // Active members, including those with no devices or deliveries. A null
  // device list means unavailable. Only a confirmed sync advances the clock.
  members: Array<{
    teamId: string; memberId: string; name: string; broadcasting: boolean; projects: string[] | null;
    devices: Array<{ connected: boolean; lastSyncAt: string | null }> | null;
  }>;
  // One row per visible, committed team copy, after applying reader ACLs
  // and withdrawals. Resolve the folder's current name by stable ID.
  deliveries: Array<{
    teamId: string; memberId: string; folderId: string; name: string; deliveredAt: string;
  }>;
}

function latest(a: string | null, b: string | null): string | null {
  const ta = a ? Date.parse(a) : Number.NaN;
  const tb = b ? Date.parse(b) : Number.NaN;
  if (Number.isFinite(tb) && (!Number.isFinite(ta) || tb > ta)) return b;
  return Number.isFinite(ta) ? a : null;
}

/** Mount behind the host's sync authentication. Resolve the current active
 * seat from the verified principal, never from an identity in the query. */
export function registerTeamActivity(app: Express, source: {
  activeSeat(req: Request, teamId: string): Promise<Seat | null>;
  snapshot(viewer: Seat): Promise<Snapshot>;
}) {
  app.get('/api/teambrain/cli/activity', async (req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Vary', 'Authorization');
    try {
      const team = activityTeamId.safeParse(req.query.team_id);
      if (!team.success) return res.sendStatus(400);
      const teamId = team.data;
      const viewer = await source.activeSeat(req, teamId);
      if (!viewer || viewer.teamId !== teamId || !managesTeam(viewer.role)) return res.sendStatus(403);
      const data = await source.snapshot(viewer);
      if (data.teamId !== teamId || data.viewerId !== viewer.memberId ||
          data.members.some(m => m.teamId !== teamId)) return res.sendStatus(403);
      const folders = new Map<string, Map<string, ActivityMember['folders'][number]>>();
      for (const row of data.deliveries) {
        if (row.teamId !== teamId) return res.sendStatus(403);
        const byFolder = folders.get(row.memberId) ?? new Map<string, ActivityMember['folders'][number]>();
        folders.set(row.memberId, byFolder);
        const prior = byFolder.get(row.folderId);
        byFolder.set(row.folderId, {
          name: row.name, count: (prior?.count ?? 0) + 1,
          lastDeliveryAt: latest(prior?.lastDeliveryAt ?? null, row.deliveredAt),
        });
      }
      const members = data.members.map(m => ({
        memberId: m.memberId, name: m.name,
        syncEnabled: m.devices?.some(d => d.connected) ?? null,
        lastSyncAt: m.devices?.reduce<string | null>((at, d) => latest(at, d.lastSyncAt), null) ?? null,
        sharing: m.broadcasting && m.projects?.length !== 0,
        folders: Array.from(folders.get(m.memberId)?.values() ?? []),
      }));
      const report = activitySchema.parse({ teamId, members });
      const current = await source.activeSeat(req, teamId);
      if (current?.teamId !== teamId || current.memberId !== viewer.memberId || !managesTeam(current.role)) {
        return res.sendStatus(403);
      }
      res.setHeader(TEAM_ID_HEADER, teamId);
      res.json(report);
    } catch (error) { next(error); }
  });
}
