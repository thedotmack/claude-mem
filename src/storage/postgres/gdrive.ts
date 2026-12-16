// SPDX-License-Identifier: Apache-2.0

import type { GDriveMode, GDriveState } from '../../shared/gdrive.js';
import type { CanonicalMutation } from '../../services/sync/CanonicalContent.js';
import { withPostgresTransaction, type PostgresPool } from './pool.js';
import { newId, queryOne, toEpoch, toJsonObject, type JsonObject, type PostgresQueryable } from './utils.js';

export interface UserDriveConnection {
  userId: string;
  teamId: string | null;
  projectId: string | null;
  googleEmail: string | null;
  encryptedRefreshToken: string;
  driveFolderId: string | null;
  mode: GDriveMode;
  state: GDriveState;
  lastSyncAtEpoch: number | null;
  lastBackupAtEpoch: number | null;
  lastError: string | null;
  syncCursorEpoch: number;
  syncCursorId: string;
  deviceCursors: Record<string, string>;
  createdAtEpoch: number;
  updatedAtEpoch: number;
}

interface UserDriveConnectionRow {
  user_id: string;
  team_id: string | null;
  project_id: string | null;
  google_email: string | null;
  encrypted_refresh_token: string;
  drive_folder_id: string | null;
  mode: GDriveMode;
  state: GDriveState;
  last_sync_at: Date | null;
  last_backup_at: Date | null;
  last_error: string | null;
  sync_cursor_epoch: string | number;
  sync_cursor_id: string | null;
  device_cursors: unknown;
  created_at: Date;
  updated_at: Date;
}

export interface ServerDriveSnapshot {
  version: 1;
  exportedAt: string;
  teamId: string;
  projects: Array<{ id: string; name: string; metadata: JsonObject; createdAtEpoch: number }>;
  sessions: Array<{
    id: string;
    projectId: string;
    externalSessionId: string | null;
    contentSessionId: string | null;
    platformSource: string | null;
    metadata: JsonObject;
    startedAtEpoch: number;
  }>;
  observations: Array<{
    id: string;
    projectId: string;
    serverSessionId: string | null;
    kind: string;
    content: string;
    generationKey: string | null;
    metadata: JsonObject;
    createdAtEpoch: number;
  }>;
}

function mapConnectionRow(row: UserDriveConnectionRow): UserDriveConnection {
  const cursorsRaw = toJsonObject(row.device_cursors);
  const deviceCursors: Record<string, string> = {};
  for (const [k, v] of Object.entries(cursorsRaw)) {
    if (typeof v === 'string') deviceCursors[k] = v;
  }
  return {
    userId: row.user_id,
    teamId: row.team_id,
    projectId: row.project_id ?? null,
    googleEmail: row.google_email,
    encryptedRefreshToken: row.encrypted_refresh_token,
    driveFolderId: row.drive_folder_id,
    mode: row.mode,
    state: row.state,
    lastSyncAtEpoch: row.last_sync_at ? toEpoch(row.last_sync_at) : null,
    lastBackupAtEpoch: row.last_backup_at ? toEpoch(row.last_backup_at) : null,
    lastError: row.last_error,
    syncCursorEpoch: Number(row.sync_cursor_epoch ?? 0),
    syncCursorId: row.sync_cursor_id ?? '',
    deviceCursors,
    createdAtEpoch: toEpoch(row.created_at),
    updatedAtEpoch: toEpoch(row.updated_at),
  };
}

export class PostgresUserDriveRepository {
  constructor(private readonly client: PostgresQueryable) {}

  async getConnection(userId: string): Promise<UserDriveConnection | null> {
    const row = await queryOne<UserDriveConnectionRow>(
      this.client,
      `SELECT * FROM user_drive_connections WHERE user_id = $1`,
      [userId],
    );
    return row ? mapConnectionRow(row) : null;
  }

  async upsertConnection(input: {
    userId: string;
    teamId: string | null;
    projectId?: string | null;
    googleEmail: string | null;
    encryptedRefreshToken: string;
    driveFolderId: string | null;
    mode?: GDriveMode;
  }): Promise<UserDriveConnection> {
    const row = await queryOne<UserDriveConnectionRow>(
      this.client,
      `
        INSERT INTO user_drive_connections (
          user_id, team_id, project_id, google_email, encrypted_refresh_token, drive_folder_id, mode, state, last_error
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'connected', NULL)
        ON CONFLICT (user_id) DO UPDATE SET
          team_id = COALESCE(user_drive_connections.team_id, EXCLUDED.team_id),
          project_id = COALESCE(user_drive_connections.project_id, EXCLUDED.project_id),
          google_email = EXCLUDED.google_email,
          encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
          drive_folder_id = COALESCE(EXCLUDED.drive_folder_id, user_drive_connections.drive_folder_id),
          mode = EXCLUDED.mode,
          state = 'connected',
          last_error = NULL,
          sync_cursor_epoch = CASE
            WHEN (user_drive_connections.google_email IS NOT NULL AND EXCLUDED.google_email IS NOT NULL
                  AND lower(user_drive_connections.google_email) <> lower(EXCLUDED.google_email))
              OR (user_drive_connections.drive_folder_id IS NOT NULL AND EXCLUDED.drive_folder_id IS NOT NULL
                  AND user_drive_connections.drive_folder_id <> EXCLUDED.drive_folder_id)
            THEN 0
            ELSE user_drive_connections.sync_cursor_epoch
          END,
          sync_cursor_id = CASE
            WHEN (user_drive_connections.google_email IS NOT NULL AND EXCLUDED.google_email IS NOT NULL
                  AND lower(user_drive_connections.google_email) <> lower(EXCLUDED.google_email))
              OR (user_drive_connections.drive_folder_id IS NOT NULL AND EXCLUDED.drive_folder_id IS NOT NULL
                  AND user_drive_connections.drive_folder_id <> EXCLUDED.drive_folder_id)
            THEN ''
            ELSE user_drive_connections.sync_cursor_id
          END,
          device_cursors = CASE
            WHEN (user_drive_connections.google_email IS NOT NULL AND EXCLUDED.google_email IS NOT NULL
                  AND lower(user_drive_connections.google_email) <> lower(EXCLUDED.google_email))
              OR (user_drive_connections.drive_folder_id IS NOT NULL AND EXCLUDED.drive_folder_id IS NOT NULL
                  AND user_drive_connections.drive_folder_id <> EXCLUDED.drive_folder_id)
            THEN '{}'::jsonb
            ELSE user_drive_connections.device_cursors
          END,
          updated_at = now()
        RETURNING *
      `,
      [
        input.userId,
        input.teamId,
        input.projectId ?? null,
        input.googleEmail,
        input.encryptedRefreshToken,
        input.driveFolderId,
        input.mode ?? 'both',
      ],
    );
    return mapConnectionRow(row!);
  }

  async updateConnection(
    userId: string,
    patch: {
      mode?: GDriveMode;
      state?: GDriveState;
      driveFolderId?: string | null;
      encryptedRefreshToken?: string;
      lastSyncAt?: Date | null;
      lastBackupAt?: Date | null;
      lastError?: string | null;
      syncCursorEpoch?: number;
      syncCursorId?: string;
      deviceCursors?: Record<string, string>;
    },
  ): Promise<UserDriveConnection | null> {
    const sets: string[] = ['updated_at = now()'];
    const params: unknown[] = [userId];
    const add = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (patch.mode !== undefined) add('mode', patch.mode);
    if (patch.state !== undefined) add('state', patch.state);
    if (patch.driveFolderId !== undefined) add('drive_folder_id', patch.driveFolderId);
    if (patch.encryptedRefreshToken !== undefined) add('encrypted_refresh_token', patch.encryptedRefreshToken);
    if (patch.lastSyncAt !== undefined) add('last_sync_at', patch.lastSyncAt);
    if (patch.lastBackupAt !== undefined) add('last_backup_at', patch.lastBackupAt);
    if (patch.lastError !== undefined) add('last_error', patch.lastError);
    if (patch.syncCursorEpoch !== undefined) add('sync_cursor_epoch', patch.syncCursorEpoch);
    if (patch.syncCursorId !== undefined) add('sync_cursor_id', patch.syncCursorId);
    if (patch.deviceCursors !== undefined) add('device_cursors', JSON.stringify(patch.deviceCursors), '::jsonb');

    const row = await queryOne<UserDriveConnectionRow>(
      this.client,
      `UPDATE user_drive_connections SET ${sets.join(', ')} WHERE user_id = $1 RETURNING *`,
      params,
    );
    return row ? mapConnectionRow(row) : null;
  }

  async deleteConnection(userId: string): Promise<boolean> {
    const result = await this.client.query(
      `DELETE FROM user_drive_connections WHERE user_id = $1`,
      [userId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async exportTeamSnapshot(teamId: string, projectId?: string | null): Promise<ServerDriveSnapshot> {
    const projectClause = projectId ? 'AND id = $2' : '';
    const scopedClause = projectId ? 'AND project_id = $2' : '';
    const params = projectId ? [teamId, projectId] : [teamId];

    const projectsRes = await this.client.query<{ id: string; name: string; metadata: unknown; created_at: Date }>(
      `SELECT id, name, metadata, created_at FROM projects WHERE team_id = $1 ${projectClause} ORDER BY created_at ASC`,
      params,
    );
    const sessionsRes = await this.client.query<{
      id: string;
      project_id: string;
      external_session_id: string | null;
      content_session_id: string | null;
      platform_source: string | null;
      metadata: unknown;
      started_at: Date;
    }>(
      `SELECT id, project_id, external_session_id, content_session_id, platform_source, metadata, started_at
       FROM server_sessions WHERE team_id = $1 ${scopedClause} ORDER BY started_at ASC`,
      params,
    );
    const obsRes = await this.client.query<{
      id: string;
      project_id: string;
      server_session_id: string | null;
      kind: string;
      content: string;
      generation_key: string | null;
      metadata: unknown;
      created_at: Date;
    }>(
      `SELECT id, project_id, server_session_id, kind, content, generation_key, metadata, created_at
       FROM observations WHERE team_id = $1 ${scopedClause} ORDER BY created_at ASC`,
      params,
    );

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      teamId,
      projects: projectsRes.rows.map(r => ({
        id: r.id,
        name: r.name,
        metadata: toJsonObject(r.metadata),
        createdAtEpoch: toEpoch(r.created_at),
      })),
      sessions: sessionsRes.rows.map(r => ({
        id: r.id,
        projectId: r.project_id,
        externalSessionId: r.external_session_id,
        contentSessionId: r.content_session_id,
        platformSource: r.platform_source,
        metadata: toJsonObject(r.metadata),
        startedAtEpoch: toEpoch(r.started_at),
      })),
      observations: obsRes.rows.map(r => ({
        id: r.id,
        projectId: r.project_id,
        serverSessionId: r.server_session_id,
        kind: r.kind,
        content: r.content,
        generationKey: r.generation_key,
        metadata: toJsonObject(r.metadata),
        createdAtEpoch: toEpoch(r.created_at),
      })),
    };
  }

  /**
   * Keyset-paginated read of server-originated observations after `(afterEpochMs, afterId)`.
   * Orders by `(updated_at, id)` so backdated snapshot restores or imported records
   * get picked up cleanly and identical timestamps never drop rows across page boundaries.
   * Excludes rows pulled from local Google Drive ops so they do not echo back as duplicates.
   */
  async listObservationsAfterCursor(
    teamId: string,
    afterEpochMs: number,
    afterId = '',
    projectId?: string | null,
    limit = 200,
  ): Promise<Array<{
    id: string;
    projectId: string;
    projectName: string;
    serverSessionId: string | null;
    kind: string;
    content: string;
    generationKey: string | null;
    metadata: JsonObject;
    createdAtEpoch: number;
    updatedAtEpoch: number;
  }>> {
    const params: unknown[] = [teamId, new Date(afterEpochMs), afterId];
    let projectFilter = '';
    if (projectId) {
      params.push(projectId);
      projectFilter = `AND o.project_id = $${params.length}`;
    }
    params.push(limit);
    const res = await this.client.query<{
      id: string;
      project_id: string;
      project_name: string;
      server_session_id: string | null;
      kind: string;
      content: string;
      generation_key: string | null;
      metadata: unknown;
      created_at: Date;
      updated_at: Date;
    }>(
      `
        SELECT o.id, o.project_id, p.name AS project_name, o.server_session_id,
               o.kind, o.content, o.generation_key, o.metadata, o.created_at, o.updated_at
        FROM observations o
        JOIN projects p ON p.id = o.project_id AND p.team_id = o.team_id
        WHERE o.team_id = $1
          AND (o.updated_at > $2 OR (o.updated_at = $2 AND o.id > $3))
          AND NOT (o.metadata ? 'gdrive_origin_device')
          AND COALESCE(o.generation_key, '') NOT LIKE 'gdrive:%'
          ${projectFilter}
        ORDER BY o.updated_at ASC, o.id ASC
        LIMIT $${params.length}
      `,
      params,
    );
    return res.rows.map(r => ({
      id: r.id,
      projectId: r.project_id,
      projectName: r.project_name,
      serverSessionId: r.server_session_id,
      kind: r.kind,
      content: r.content,
      generationKey: r.generation_key,
      metadata: toJsonObject(r.metadata),
      createdAtEpoch: toEpoch(r.created_at),
      updatedAtEpoch: toEpoch(r.updated_at),
    }));
  }
}

export async function importServerDriveSnapshot(
  pool: PostgresPool,
  targetTeamId: string,
  snapshot: ServerDriveSnapshot,
  scopedProjectId?: string | null,
): Promise<{ importedProjects: number; importedSessions: number; importedObservations: number }> {
  return withPostgresTransaction(pool, async tx => {
    let importedProjects = 0;
    let importedSessions = 0;
    let importedObservations = 0;

    const allowedProjectIds = new Set<string>();
    for (const p of snapshot.projects) {
      if (scopedProjectId && p.id !== scopedProjectId) continue;
      allowedProjectIds.add(p.id);
      const res = await tx.query(
        `
          INSERT INTO projects (id, team_id, name, metadata, created_at)
          VALUES ($1, $2, $3, $4::jsonb, $5)
          ON CONFLICT (id) DO NOTHING
        `,
        [p.id, targetTeamId, p.name, JSON.stringify(p.metadata ?? {}), new Date(p.createdAtEpoch)],
      );
      importedProjects += res.rowCount ?? 0;
    }

    for (const s of snapshot.sessions) {
      if (scopedProjectId && s.projectId !== scopedProjectId) continue;
      if (!allowedProjectIds.has(s.projectId)) continue;
      const res = await tx.query(
        `
          INSERT INTO server_sessions (
            id, project_id, team_id, external_session_id, content_session_id, platform_source, metadata, started_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
          ON CONFLICT (id) DO NOTHING
        `,
        [
          s.id,
          s.projectId,
          targetTeamId,
          s.externalSessionId,
          s.contentSessionId,
          s.platformSource,
          JSON.stringify(s.metadata ?? {}),
          new Date(s.startedAtEpoch),
        ],
      );
      importedSessions += res.rowCount ?? 0;
    }

    for (const obs of snapshot.observations) {
      if (scopedProjectId && obs.projectId !== scopedProjectId) continue;
      if (!allowedProjectIds.has(obs.projectId)) continue;
      const genKey = obs.generationKey ?? `gdrive_restore:${obs.id}`;
      const res = await tx.query(
        `
          INSERT INTO observations (
            id, project_id, team_id, server_session_id, kind, content, generation_key, metadata, created_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
          ON CONFLICT DO NOTHING
        `,
        [
          obs.id || newId(),
          obs.projectId,
          targetTeamId,
          obs.serverSessionId,
          obs.kind || 'observation',
          obs.content,
          genKey,
          JSON.stringify(obs.metadata ?? {}),
          new Date(obs.createdAtEpoch),
        ],
      );
      importedObservations += res.rowCount ?? 0;
    }

    return { importedProjects, importedSessions, importedObservations };
  });
}

function parseRevBigInt(raw: unknown): bigint {
  if (typeof raw === 'string' && /^[0-9]+$/.test(raw)) return BigInt(raw);
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return BigInt(Math.floor(raw));
  return 0n;
}

export async function upsertRemoteObservationIntoPostgres(
  pool: PostgresPool,
  input: {
    teamId: string;
    scopedProjectId?: string | null;
    projectName: string;
    generationKey: string;
    entityRev: string;
    kind: string;
    content: string;
    metadata: JsonObject;
    createdAtEpoch: number;
  },
): Promise<boolean> {
  return withPostgresTransaction(pool, async tx => {
    let projectId = input.scopedProjectId ?? null;
    if (!projectId) {
      const existing = await tx.query<{ id: string }>(
        `SELECT id FROM projects WHERE team_id = $1 AND name = $2 LIMIT 1`,
        [input.teamId, input.projectName],
      );
      if (existing.rows[0]?.id) {
        projectId = existing.rows[0].id;
      } else {
        projectId = newId();
        await tx.query(
          `INSERT INTO projects (id, team_id, name, metadata) VALUES ($1, $2, $3, '{}'::jsonb) ON CONFLICT (id) DO NOTHING`,
          [projectId, input.teamId, input.projectName],
        );
      }
    }

    const existingObs = await tx.query<{ id: string; metadata: unknown }>(
      `SELECT id, metadata FROM observations WHERE team_id = $1 AND project_id = $2 AND generation_key = $3 LIMIT 1`,
      [input.teamId, projectId, input.generationKey],
    );
    const mergedMeta: JsonObject = {
      ...input.metadata,
      gdrive_entity_rev: input.entityRev,
    };

    if (existingObs.rows[0]) {
      const currentMeta = toJsonObject(existingObs.rows[0].metadata);
      const currentRev = parseRevBigInt(currentMeta.gdrive_entity_rev);
      const nextRev = parseRevBigInt(input.entityRev);
      if (nextRev <= currentRev) return false;
      const updated = await tx.query(
        `
          UPDATE observations
          SET kind = $1, content = $2, metadata = $3::jsonb, updated_at = now()
          WHERE id = $4
        `,
        [input.kind, input.content, JSON.stringify(mergedMeta), existingObs.rows[0].id],
      );
      return (updated.rowCount ?? 0) > 0;
    }

    const inserted = await tx.query(
      `
        INSERT INTO observations (
          id, project_id, team_id, kind, content, generation_key, metadata, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)
        ON CONFLICT DO NOTHING
      `,
      [
        newId(),
        projectId,
        input.teamId,
        input.kind,
        input.content,
        input.generationKey,
        JSON.stringify(mergedMeta),
        new Date(input.createdAtEpoch),
      ],
    );
    return (inserted.rowCount ?? 0) > 0;
  });
}

export async function deleteRemoteObservationInPostgres(
  pool: PostgresPool,
  input: {
    teamId: string;
    scopedProjectId?: string | null;
    generationKey: string;
  },
): Promise<number> {
  if (input.scopedProjectId) {
    const res = await pool.query(
      `DELETE FROM observations WHERE team_id = $1 AND project_id = $2 AND generation_key = $3`,
      [input.teamId, input.scopedProjectId, input.generationKey],
    );
    return res.rowCount ?? 0;
  }
  const res = await pool.query(
    `DELETE FROM observations WHERE team_id = $1 AND generation_key = $2`,
    [input.teamId, input.generationKey],
  );
  return res.rowCount ?? 0;
}

export async function applyRemoteMutationInPostgres(
  pool: PostgresPool,
  input: {
    teamId: string;
    scopedProjectId?: string | null;
    mutation: CanonicalMutation;
  },
): Promise<boolean> {
  const m = input.mutation as unknown as Record<string, unknown>;
  if (m.op === 'set_title') {
    const target = (typeof m.target === 'object' && m.target !== null ? m.target : {}) as Record<string, unknown>;
    const fields = (typeof m.fields === 'object' && m.fields !== null ? m.fields : {}) as Record<string, unknown>;
    const title = typeof fields.custom_title === 'string' ? fields.custom_title : null;
    const contentSessionId = typeof target.content_session_id === 'string' ? target.content_session_id : null;
    const memorySessionId = typeof target.memory_session_id === 'string' ? target.memory_session_id : null;
    if (!title || (!contentSessionId && !memorySessionId)) return false;

    const params: unknown[] = [input.teamId, JSON.stringify({ custom_title: title })];
    const scopeClause = input.scopedProjectId ? (params.push(input.scopedProjectId), `AND project_id = $${params.length}`) : '';
    const matchClause = contentSessionId
      ? (params.push(contentSessionId), `AND content_session_id = $${params.length}`)
      : (params.push(memorySessionId), `AND id = $${params.length}`);

    const res = await pool.query(
      `UPDATE server_sessions SET metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb WHERE team_id = $1 ${scopeClause} ${matchClause}`,
      params,
    );
    return (res.rowCount ?? 0) > 0;
  }
  return false;
}
