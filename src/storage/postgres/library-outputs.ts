import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { validateLibraryRepresentation } from '../../shared/library-representation.js';
import type { QueryResultRow } from 'pg';
import type { LibraryOutput, LibraryOutputsPayload } from '../../shared/library-outputs.js';
import { libraryFailureReason } from '../../shared/library-outputs.js';
import { libraryOutputIdentity } from '../../shared/library-output-identity.js';
import { normalizePlatformSource } from '../../shared/platform-source.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { withPostgresTransaction, type PostgresPool, type PostgresPoolClient } from './pool.js';
import { PostgresServerSessionsRepository } from './server-sessions.js';
import { requestedFiles, inspectCriteria, type RequestedFile } from '../../services/work-view/delivery-criteria.js';
import { plausibleLiveOwnerPrompt } from '../../services/work-view/live-feed-owner-prompt.js';
import { privateInspectionText } from '../../services/work-view/inspection-privacy.js';
import { inspectDeliveryPdf } from '../../services/work-view/inspect-delivery-pdf.js';
import { inspectDeliveryFile } from '../../services/work-view/inspect-delivery-file.js';
import { isFeedWording } from '../../services/work-view/work-feed-schema.js';
import { REQUEST_BINDING_REASONS, type DeliveryInspection } from '../../shared/delivery-inspection.js';

export interface LibraryScope { teamId: string; projectId: string; apiKeyId?: string | null }
type Session = { id: string; label: string; session_agent_id: string | null; session_agent_type:string | null };
export class LibraryVersionConflict extends Error {}
type ServerRequestRef = {kind:'server-prompt'; sessionId:string; startedAtEpoch:number; href:string};
type ServerInspection = Omit<DeliveryInspection,'request'> & {request:ServerRequestRef; sourceHash:string};
type CatalogRow = QueryResultRow & {
  project_id: string;
  asset_id: string; server_session_id: string; producer_id: string;
  explicit_request: boolean; bound_request_digest: string | null; inspection: ServerInspection | null;
  event_at: string; request_started_at: string | null; agent_id: string | null; metadata: LibraryOutput; representation_hash: string | null;
};
type LibraryTurn = {starts_at:string; permitted:boolean; requires_binding:boolean; prompt_digest:string | null; request_key_id:string | null; request_text:string | null; request_proof:string | null};
function matchesTurnProof(turn:Pick<LibraryTurn,'requires_binding'|'request_key_id'|'request_proof'>, at:number,
  scope:LibraryScope, payload:LibraryOutputsPayload):boolean {
  if (!turn.requires_binding) return false;
  const proof=payload.serverRequestProof;
  return !!proof && !!turn.request_proof && scope.apiKeyId === turn.request_key_id && payload.requestStartedAtEpoch === at &&
    proof.length === 64 && turn.request_proof.length === 64 && /^[a-f0-9]{64}$/.test(proof) &&
    timingSafeEqual(Buffer.from(proof),Buffer.from(turn.request_proof));
}
function canWriteTurn(turn:Pick<LibraryTurn,'requires_binding'|'request_key_id'>, scope:LibraryScope):boolean {
  return !turn.requires_binding || (!!turn.request_key_id && turn.request_key_id === scope.apiKeyId);
}
const sessionColumns = `s.id, COALESCE(NULLIF(s.metadata->>'project',''),s.project_id) AS label,
    s.agent_id AS session_agent_id,s.agent_type AS session_agent_type`;
const publicTurnJoin = `JOIN library_turn_permissions t ON t.server_session_id=o.server_session_id
  AND t.starts_at=o.request_started_at AND t.permitted`;
const matchesRequest = `t.prompt_digest=o.bound_request_digest
  AND encode(sha256(convert_to(t.request_text,'UTF8')),'hex')=o.bound_request_digest`;
const currentInspection = `CASE WHEN o.inspection IS NOT NULL AND ${matchesRequest}
  AND o.inspection->>'requestHash'=o.bound_request_digest AND o.inspection->>'sourceHash'=o.metadata->>'contentHash'
  AND o.inspection->>'assetVersion'=o.metadata->>'version' AND o.inspection->>'inspectedHash'=o.representation_hash
  THEN o.inspection END AS inspection`;

function readableSession(scope: LibraryScope, session: Session): boolean {
  const excluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS ?? '';
  return !isProjectExcluded(scope.projectId, excluded) && !isProjectExcluded(session.label, excluded);
}

async function lockLibraryProject(client: PostgresPoolClient, scope: LibraryScope) {
  return (await client.query<{erased_at:string | null}>(`SELECT library_erased_at_epoch AS erased_at
    FROM projects WHERE id=$1 AND team_id=$2 FOR SHARE`, [scope.projectId,scope.teamId])).rows[0];
}

/** A server without uploaded bytes can still display the producer's outcome. */
function catalogItem(row: CatalogRow) {
  const { representation, inspection:_untrusted, ...metadata } = row.metadata as LibraryOutput & {inspection?:unknown};
  return { ...metadata, occurredAtEpoch: Number(row.event_at), id: row.asset_id, producerId: row.producer_id,
    serverSessionId: row.server_session_id, agentId: row.agent_id,
    ...(row.explicit_request && row.request_started_at !== null && {requestStartedAtEpoch:Number(row.request_started_at)}),
    availability: row.representation_hash ? 'available' : metadata.availability === 'available' ? 'origin-only' : metadata.availability,
    ...(row.representation_hash && representation ? { representation } : {}),
    ...(row.inspection && {inspection:row.inspection}),
    ...(metadata.failureCode ? {failureReason: libraryFailureReason(metadata.failureCode)} : {}) };
}

function requestRef(row: CatalogRow): ServerRequestRef {
  return {kind:'server-prompt',sessionId:row.server_session_id,startedAtEpoch:Number(row.request_started_at),
    href:`/v1/library/outputs/${encodeURIComponent(row.asset_id)}/request?projectId=${encodeURIComponent(row.project_id)}`};
}

async function inspectBoundUpload(row: CatalogRow, criteria: RequestedFile[], bytes: Buffer): Promise<ServerInspection | undefined> {
  const file = row.metadata;
  if (!row.bound_request_digest || !row.request_started_at || !file.representation || !file.contentHash) return;
  const item = criteria.find(entry => entry.name === file.name) ?? (criteria.length === 1 && !criteria[0].name ? criteria[0] : undefined);
  if (!file.signal || (file.signal === 'write' && !item?.name)) return;
  const recipe = file.representation.recipe;
  const format = item?.checks.find(check => check.format)?.format;
  const pages = recipe === 'library-qpdf-v1' || (!item?.pdf && recipe === 'library-office-pdf-v1')
    ? await inspectDeliveryPdf(bytes) : undefined;
  const content = format ? await inspectDeliveryFile(bytes,recipe,{title:file.name,contentHash:file.contentHash},format) : undefined;
  const findings = item ? inspectCriteria(item,pages,content) : [{
    criterion:'Requested output',result:'unmet' as const,evidence:'This version does not identify one of the requested files.',
  }];
  if (findings.some(f => !isFeedWording(f.criterion,240) || !isFeedWording(f.evidence,320)) ||
      privateInspectionText(findings.flatMap(f => [f.criterion,f.evidence]))) return;
  return {request:requestRef(row), sourceHash:file.contentHash,
    requestRevision:String(row.request_started_at), requestHash:row.bound_request_digest, assetVersion:file.version,
    inspectedHash:file.representation.sha256,
    deliveredToLibrary:!!item?.library && (file.signal === 'attachment' || file.signal === 'declaration'), findings};
}

/** All access goes through the session in the authenticated team and project.
 * Metadata registration has no path into the server's generation outbox. */
export class PostgresLibraryOutputs {
  constructor(private readonly pool: PostgresPool) {}

  /** Only a fresh, authenticated host submit can establish criteria. Preserve
   * the existing privacy decision on duplicate and out-of-order starts. */
  async recordTurn(scope: LibraryScope, sessionId: string, startsAt: number, prompt: unknown, bindRequest = false, inspectRequest = false, nativeId?:string) {
    const text = typeof prompt === 'string' ? stripMemoryTags(prompt).trim() : '';
    const digest = text ? createHash('sha256').update(text).digest('hex') : null;
    return withPostgresTransaction(this.pool, async client => {
      const project = await lockLibraryProject(client, scope);
      if (!project || (project.erased_at !== null && startsAt <= Number(project.erased_at))) return;
      const session = await client.query<Session>(`SELECT ${sessionColumns} FROM server_sessions s
        WHERE s.id=$1 AND s.project_id=$2 AND s.team_id=$3 FOR UPDATE`, [sessionId,scope.projectId,scope.teamId]);
      if (!session.rowCount) return;
      const requestKey = bindRequest ? scope.apiKeyId ?? null : null;
      if (requestKey && nativeId) {
        const prior = (await client.query<{starts_at:string}>(`SELECT starts_at FROM library_native_requests
          WHERE server_session_id=$1 AND request_key_id=$2 AND native_id=$3`, [sessionId,requestKey,nativeId])).rows[0];
        if (prior) startsAt=Number(prior.starts_at);
      }
      const newer = bindRequest && (await client.query('SELECT 1 FROM library_turn_permissions WHERE server_session_id=$1 AND starts_at>$2 LIMIT 1',
        [sessionId,startsAt])).rowCount;
      const canInspect = inspectRequest && nativeId && requestKey && text.length <= 8192 &&
        !session.rows[0].session_agent_id && !session.rows[0].session_agent_type &&
        typeof prompt === 'string' && !privateInspectionText([prompt]) && plausibleLiveOwnerPrompt(text) &&
        readableSession(scope,session.rows[0]);
      const currentGrant = bindRequest && !newer && readableSession(scope,session.rows[0]);
      const turn = await client.query<LibraryTurn>(`INSERT INTO library_turn_permissions AS t
        (server_session_id,starts_at,permitted,prompt_digest,request_key_id,request_text,requires_binding,request_proof)
        VALUES($1,$2,$3,$4,CASE WHEN $7::boolean THEN $5::text END,$6,$5::text IS NOT NULL,$10)
        ON CONFLICT(server_session_id,starts_at) DO UPDATE SET
          permitted=t.permitted AND EXCLUDED.permitted AND coalesce(t.prompt_digest=EXCLUDED.prompt_digest,false)
            AND t.requires_binding=EXCLUDED.requires_binding AND (NOT t.requires_binding OR t.request_key_id=$5)
            AND ($9::text IS NULL OR EXISTS (SELECT 1 FROM library_native_requests n WHERE n.server_session_id=t.server_session_id
              AND n.starts_at=t.starts_at AND n.request_key_id=$5 AND n.native_id=$9))
            AND NOT EXISTS (SELECT 1 FROM library_native_requests n WHERE n.server_session_id=t.server_session_id
              AND n.starts_at=t.starts_at AND n.native_id IS DISTINCT FROM $9),
          prompt_digest=coalesce(t.prompt_digest,EXCLUDED.prompt_digest),
          request_text=CASE WHEN t.permitted AND t.prompt_digest=EXCLUDED.prompt_digest
            AND t.request_key_id=$5 AND $8::boolean THEN t.request_text END
        RETURNING permitted,request_text,requires_binding,request_key_id,request_proof`, [sessionId,startsAt,Boolean(text),digest,requestKey,
        canInspect && currentGrant && Math.abs(Date.now()-startsAt) < 60_000 ? text : null,currentGrant,!!canInspect,nativeId ?? null,
        currentGrant && requestKey && text ? randomBytes(32).toString('hex') : null]);
      if (requestKey && nativeId) await client.query(`INSERT INTO library_native_requests
        (server_session_id,request_key_id,native_id,starts_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [sessionId,requestKey,nativeId,startsAt]);
      if (!turn.rows[0].permitted && turn.rows[0].request_text) await client.query(`UPDATE library_turn_permissions
        SET request_text=NULL WHERE server_session_id=$1 AND starts_at=$2`, [sessionId,startsAt]);
      // An out-of-order start can invalidate the original request binding,
      // including when both requests are public. Never reattribute that file.
      await client.query(`DELETE FROM library_outputs o WHERE server_session_id=$1 AND event_at >= $2
        AND (NOT $3::boolean OR o.request_started_at IS DISTINCT FROM $2)
        AND NOT EXISTS (SELECT 1 FROM library_turn_permissions t WHERE t.server_session_id=$1
          AND t.starts_at > $2 AND t.starts_at <= o.event_at)`, [sessionId,startsAt,turn.rows[0].permitted]);
      if (!turn.rows[0].request_text) await client.query(`UPDATE library_outputs SET inspection=NULL,bound_request_digest=NULL
        WHERE server_session_id=$1 AND request_started_at=$2 AND bound_request_digest IS NOT NULL`, [sessionId,startsAt]);
      if (currentGrant && turn.rows[0].permitted && requestKey && turn.rows[0].request_key_id===requestKey && turn.rows[0].request_proof) {
        return {requestStartedAtEpoch:startsAt, serverRequestProof:turn.rows[0].request_proof, ...(nativeId && {nativePromptId:nativeId})};
      }
    });
  }

  async register(scope: LibraryScope, payload: LibraryOutputsPayload) {
    if (payload.requestNativeId) return null; // This catalog authenticates timestamp-bound turns.
    return withPostgresTransaction(this.pool, async client => {
      const project = await lockLibraryProject(client, scope);
      if (!project) return null;
      const id = await new PostgresServerSessionsRepository(client).findIdByContentSessionId({
        ...scope, contentSessionId: payload.contentSessionId, platformSource: normalizePlatformSource(payload.platformSource),
      });
      if (!id) return null;
      const session = (await client.query<Session>(`
        SELECT ${sessionColumns} FROM server_sessions s
        WHERE s.id=$1 AND s.team_id=$2 AND s.project_id=$3 FOR SHARE OF s`, [id, scope.teamId, scope.projectId])).rows[0];
      if (!session || !readableSession(scope, session)) return null;
      const results: Array<{id: string; stored: boolean}> = [];
      for (const file of payload.files) {
        if (project.erased_at !== null && file.occurredAtEpoch <= Number(project.erased_at)) continue;
        const turn = await client.query<LibraryTurn>(`SELECT permitted,starts_at,prompt_digest,request_key_id,request_text,requires_binding,request_proof FROM library_turn_permissions
          WHERE server_session_id=$1 AND starts_at <= $2 ORDER BY starts_at DESC LIMIT 1`, [id,file.occurredAtEpoch]);
        const binding = turn.rows[0];
        if (!binding?.permitted || (payload.requestStartedAtEpoch !== undefined &&
          payload.requestStartedAtEpoch !== Number(binding.starts_at))) continue;
        if (!canWriteTurn(binding,scope)) continue;
        const verified = matchesTurnProof(binding,Number(binding.starts_at),scope,payload);
        const boundDigest = verified && binding.request_text ? binding.prompt_digest : null;
        const key = libraryOutputIdentity(payload, file).id;
        const erased = await client.query('SELECT 1 FROM library_erased_outputs WHERE project_id=$1 AND asset_id=$2',
          [scope.projectId,key]);
        if (erased.rowCount) continue;
        const row = await client.query<{representation_hash:string | null}>(`
          INSERT INTO library_outputs AS o (project_id,asset_id,server_session_id,producer_id,agent_id,event_at,metadata,request_started_at,bound_request_digest,explicit_request)
          VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)
          ON CONFLICT(project_id,asset_id) DO UPDATE SET
            bound_request_digest=CASE WHEN o.representation_hash IS NULL
              THEN coalesce(o.bound_request_digest,EXCLUDED.bound_request_digest) ELSE o.bound_request_digest END,
            explicit_request=o.explicit_request OR EXCLUDED.explicit_request,
            metadata=CASE
            WHEN o.representation_hash IS NOT NULL THEN o.metadata
            WHEN EXCLUDED.metadata->>'failureCode' IS NULL AND EXCLUDED.metadata->'representation' IS NULL
              AND (o.metadata ? 'failureCode' OR o.metadata ? 'representation') THEN o.metadata
            ELSE o.metadata - 'failureCode' || EXCLUDED.metadata ||
              jsonb_strip_nulls(jsonb_build_object('representation',o.metadata->'representation',
                'contentHash',o.metadata->'contentHash','occurredAtEpoch',o.event_at)) END
          WHERE o.server_session_id=EXCLUDED.server_session_id AND o.producer_id=EXCLUDED.producer_id
            AND o.request_started_at=EXCLUDED.request_started_at
            AND (EXCLUDED.bound_request_digest IS NULL OR (o.event_at=EXCLUDED.event_at
              AND o.metadata->>'name'=EXCLUDED.metadata->>'name'
              AND o.metadata->>'signal' IS NOT DISTINCT FROM EXCLUDED.metadata->>'signal'))
            AND (o.bound_request_digest IS NULL OR (o.bound_request_digest=EXCLUDED.bound_request_digest
              AND o.metadata->>'name'=EXCLUDED.metadata->>'name'
              AND o.metadata->>'signal' IS NOT DISTINCT FROM EXCLUDED.metadata->>'signal'))
            AND (o.metadata->>'contentHash' IS NULL OR EXCLUDED.metadata->>'contentHash' IS NULL
              OR o.metadata->>'contentHash'=EXCLUDED.metadata->>'contentHash')
            AND (o.metadata->'representation' IS NULL OR EXCLUDED.metadata->'representation' IS NULL
              OR o.metadata->'representation'=EXCLUDED.metadata->'representation')
          RETURNING representation_hash`, [scope.projectId, key, id, payload.originDeviceId,
          payload.agentId ?? session.session_agent_id, file.occurredAtEpoch, JSON.stringify(file),binding.starts_at,boundDigest,
          verified]);
        if (!row.rowCount) throw new LibraryVersionConflict('Inconsistent Library output version');
        results.push({id:key, stored:row.rows[0].representation_hash !== null});
      }
      return results.length ? results : null;
    });
  }

  private async visible(scope: LibraryScope, id: string) {
    const row = (await this.pool.query<CatalogRow & Session & LibraryTurn & {matches_request:boolean|null}>(`SELECT o.*, ${sessionColumns}, t.request_key_id,t.requires_binding,t.request_proof,
      ${matchesRequest} AS matches_request, ${currentInspection} FROM library_outputs o
      JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
      ${publicTurnJoin}
      WHERE s.team_id=$1 AND o.project_id=$2 AND o.asset_id=$3 AND o.request_started_at IS NOT NULL`, [scope.teamId, scope.projectId, id])).rows[0];
    return row && readableSession(scope, row) ? row : null;
  }

  async detail(scope: LibraryScope, id: string) {
    const row = await this.visible(scope, id);
    if (!row) return null;
    const item = catalogItem(row);
    if (row.matches_request) return item;
    return {...item, requestBindingReason:row.bound_request_digest ? REQUEST_BINDING_REASONS.changed : REQUEST_BINDING_REASONS.missing};
  }

  async request(scope: LibraryScope, id: string) {
    const row = (await this.pool.query<CatalogRow & Session & {request_text:string}>(`SELECT o.*, ${sessionColumns}, t.request_text
      FROM library_outputs o JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
      JOIN library_turn_permissions t ON t.server_session_id=o.server_session_id AND t.starts_at=o.request_started_at
      WHERE s.team_id=$1 AND o.project_id=$2 AND o.asset_id=$3 AND t.permitted AND t.request_text IS NOT NULL
        AND t.prompt_digest=o.bound_request_digest`, [scope.teamId,scope.projectId,id])).rows[0];
    if (!row || !readableSession(scope,row) || createHash('sha256').update(row.request_text).digest('hex') !== row.bound_request_digest) return null;
    return {...requestRef(row),text:row.request_text,revision:String(row.request_started_at),sha256:row.bound_request_digest};
  }

  async list(scope: LibraryScope, before: {at:number;id:string} | null, limit: number) {
    const items: ReturnType<typeof catalogItem>[] = [];
    // Each database read is bounded, even across excluded or private sessions.
    let position = before;
    while (items.length <= limit) {
      const rows: (CatalogRow & Session)[] = (await this.pool.query<CatalogRow & Session>(`
        SELECT o.*, ${sessionColumns}, ${currentInspection} FROM library_outputs o
        JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
        ${publicTurnJoin}
        WHERE o.project_id=$1 AND s.team_id=$2 AND o.request_started_at IS NOT NULL
          AND ($3::bigint IS NULL OR (o.event_at,o.asset_id)<($3,$4))
        ORDER BY o.event_at DESC,o.asset_id DESC LIMIT $5`,
        [scope.projectId, scope.teamId, position?.at ?? null, position?.id ?? '', limit + 1])).rows;
      for (const row of rows) if (readableSession(scope, row)) items.push(catalogItem(row));
      if (rows.length <= limit) break;
      const last = rows[rows.length - 1];
      position = { at: Number(last.event_at), id: last.asset_id };
    }
    const page = items.slice(0,limit);
    const last = page[page.length - 1];
    return {items:page, nextCursor:items.length > limit ? {at:last.occurredAtEpoch, id:last.id} : null};
  }

  async expectsBytes(scope: LibraryScope, payload: LibraryOutputsPayload): Promise<boolean> {
    if (payload.requestNativeId) return false; // This catalog authenticates timestamp-bound turns.
    const file = payload.files[0];
    const row = await this.visible(scope, libraryOutputIdentity(payload, file).id);
    return !!row && this.matchesUpload(row, file, payload.requestStartedAtEpoch) && canWriteTurn(row,scope)
      && (!row.bound_request_digest || matchesTurnProof(row,Number(row.request_started_at),scope,payload));
  }

  private matchesUpload(row: CatalogRow, file: LibraryOutput, requestStartedAt?: number): boolean {
    const expected = row.metadata.representation, offered = file.representation;
    return !!expected && !!offered && row.metadata.contentHash === file.contentHash
      && Number(row.event_at) === file.occurredAtEpoch
      && (requestStartedAt === undefined || Number(row.request_started_at) === requestStartedAt)
      && expected.sha256 === offered.sha256 && expected.bytes === offered.bytes
      && expected.recipe === offered.recipe && expected.mimeType === offered.mimeType && expected.extension === offered.extension;
  }

  async attach(scope: LibraryScope, payload: LibraryOutputsPayload, bytes: Buffer): Promise<boolean> {
    if (payload.requestNativeId) return false; // This catalog authenticates timestamp-bound turns.
    const file = payload.files[0];
    const declared = file?.representation;
    if (!declared || bytes.length !== declared.bytes || createHash('sha256').update(bytes).digest('hex') !== declared.sha256
        || !validateLibraryRepresentation(bytes, declared)) return false;
    const key = libraryOutputIdentity(payload, file).id;
    return withPostgresTransaction(this.pool, async client => {
      if (!(await lockLibraryProject(client, scope))) return false;
      // The session and metadata can change between prepare and PUT.
      const row = (await client.query<CatalogRow & Session & LibraryTurn>(`SELECT o.*, ${sessionColumns}, t.request_key_id,t.requires_binding,t.request_proof,t.request_text,t.prompt_digest FROM library_outputs o
        JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
        ${publicTurnJoin}
        WHERE o.project_id=$1 AND o.asset_id=$2 AND s.team_id=$3 AND o.request_started_at IS NOT NULL FOR UPDATE OF o FOR SHARE OF s`,
        [scope.projectId,key,scope.teamId])).rows[0];
      if (!row || !readableSession(scope,row) || !this.matchesUpload(row,file,payload.requestStartedAtEpoch)) return false;
      if (!canWriteTurn(row,scope) || (row.bound_request_digest && !matchesTurnProof(row,Number(row.request_started_at),scope,payload))) return false;
      if (row.bound_request_digest && (!row.request_text || row.prompt_digest !== row.bound_request_digest ||
        createHash('sha256').update(row.request_text).digest('hex') !== row.bound_request_digest)) return false;
      if (!row.representation_hash) {
        const inspection = row.bound_request_digest && row.request_text
          ? await inspectBoundUpload(row,requestedFiles(row.request_text),bytes) : undefined;
        const hash = file.representation!.sha256;
        await client.query(`INSERT INTO library_representations (project_id,sha256,content) VALUES ($1,$2,$3)
          ON CONFLICT(project_id,sha256) DO NOTHING`, [scope.projectId,hash,bytes]);
        await client.query(`UPDATE library_outputs SET representation_hash=$1, inspection=$4::jsonb,
          metadata=metadata - 'failureCode' || '{"availability":"available"}'::jsonb
          WHERE project_id=$2 AND asset_id=$3`,
          [hash,scope.projectId,key,inspection ? JSON.stringify(inspection) : null]);
      }
      return true;
    });
  }

  async content(scope: LibraryScope, id: string) {
    const row = (await this.pool.query<CatalogRow & Session & {content:Buffer}>(`SELECT o.*, ${sessionColumns}, r.content
      FROM library_outputs o JOIN server_sessions s ON s.id=o.server_session_id AND s.project_id=o.project_id
      ${publicTurnJoin}
      JOIN library_representations r ON r.project_id=o.project_id AND r.sha256=o.representation_hash
      WHERE o.project_id=$1 AND s.team_id=$2 AND o.asset_id=$3 AND o.request_started_at IS NOT NULL`, [scope.projectId,scope.teamId,id])).rows[0];
    if (!row || !readableSession(scope,row) || !row.metadata.representation) return null;
    return {bytes:row.content, representation:row.metadata.representation};
  }
}
