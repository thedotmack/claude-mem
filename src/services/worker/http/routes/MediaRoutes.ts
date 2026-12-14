import type express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { MEDIA_LIMITS, MediaError, isMediaErrorCode, type MediaErrorCode } from '../../../../shared/media-contract.js';
import { assertMediaId, type MediaMetadata, type MediaStore } from '../../../media/store.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isOwnPageOrigin } from '../middleware.js';
import { logger } from '../../../../utils/logger.js';

const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const LOCAL_PAGE_POLICY = { allowedOrigins: [], workerHost: '' };

/** Media is private even when the operator opens the worker to the LAN. */
export function isTrustedMediaRead(req: Request): boolean {
  // Copy the worker's loopback trust boundary, using the actual socket rather
  // than req.ip: Express trust-proxy configuration must not grant pixel access.
  if (!LOOPBACK_PEERS.has(req.socket.remoteAddress ?? '')) return false;
  if (Object.keys(req.headers).some(name => name === 'forwarded' || name.startsWith('x-forwarded-') || name === 'x-real-ip')) return false;
  const host = req.headers.host;
  if (!host || /[\\/@?#\s]/.test(host)) return false;
  try {
    const target = new URL(`${req.protocol}://${host}`);
    if (!LOOPBACK_HOSTS.has(target.hostname)) return false;
  } catch { return false; }

  const origin = req.headers.origin;
  const referer = req.headers.referer;
  if (origin !== undefined) {
    if (typeof origin !== 'string') return false;
    try {
      const page = new URL(origin);
      if (page.protocol !== `${req.protocol}:` || page.origin !== origin.toLowerCase()) return false;
    } catch { return false; }
    // Same worker port, including localhost/127.0.0.1/IPv6 aliases. Unlike
    // general text CORS, another localhost port or allowlisted public page
    // does not get access to retained image bytes.
    if (!isOwnPageOrigin(origin, host, LOCAL_PAGE_POLICY)) return false;
  }
  if (referer !== undefined) {
    if (typeof referer !== 'string') return false;
    try {
      const page = new URL(referer);
      if (page.protocol !== `${req.protocol}:` || page.username || page.password
        || !isOwnPageOrigin(page.origin, host, LOCAL_PAGE_POLICY)) return false;
    } catch { return false; }
  }
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined) {
    if (site !== 'same-origin' && site !== 'same-site' && site !== 'none' && site !== 'cross-site') return false;
    // Image tags may omit Origin. Fetch metadata and Referer close that read
    // path; a different localhost port is also a foreign browser page.
    if ((site === 'cross-site' || site === 'same-site') && !origin && !referer) return false;
  }
  return true;
}

/**
 * Readiness in the four states PR #265's gallery shows (Pro's
 * `/api/observation-media/status` answers the same shape). Converting and
 * still-downloading replicas are `pending`; a failed conversion is `rejected`;
 * a deleted or unknown id is `deleted`.
 */
export type MediaStatusState = 'ready' | 'pending' | 'deleted' | 'rejected';

function statusOf(state: MediaMetadata['state']): MediaStatusState {
  switch (state) {
    case 'ready': return 'ready';
    case 'converting':
    case 'unresolved_replica': return 'pending';
    case 'failed': return 'rejected';
    case 'deleted': return 'deleted';
  }
}

/**
 * Ids per status call. Reason: one observation holds at most this many refs
 * (MEDIA_LIMITS.maxObservationRefs), the same cap as Pro's status route, so one
 * call covers any one strip.
 */
export const MEDIA_STATUS_MAX_IDS = MEDIA_LIMITS.maxObservationRefs;

function statusIds(value: unknown): string[] {
  if (typeof value !== 'string' || value === '') throw new MediaError('invalid_manifest');
  const ids = [...new Set(value.split(','))];
  if (ids.length > MEDIA_STATUS_MAX_IDS) throw new MediaError('invalid_manifest');
  return ids.map(id => assertMediaId(id));
}

/** The generic metadata body: no locator, object key, provenance or event identity. */
function safeMetadata(metadata: MediaMetadata): MediaMetadata {
  const variant = (value: MediaMetadata['viewer']): MediaMetadata['viewer'] => value && ({
    sha256: value.sha256, width: value.width, height: value.height,
    byteLength: value.byteLength, mimeType: value.mimeType,
  });
  // Project the wire fields explicitly: adding internal storage/provenance to
  // the store later must not make local locators or object keys public.
  return {
    id: metadata.id, state: metadata.state, recipe: metadata.recipe,
    encoderVersion: metadata.encoderVersion, viewer: variant(metadata.viewer),
    llm: variant(metadata.llm), failureCode: metadata.failureCode,
    capturedAt: metadata.capturedAt,
  };
}

/**
 * Express's res.json/res.send add a weak ETag (app `etag` setting) and answer
 * If-None-Match with 304. Private media responses carry no cache validators,
 * so JSON is written directly.
 */
function sendJsonWithoutCacheValidators(res: Response, status: number, body: unknown): void {
  res.status(status);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export class MediaRoutes extends BaseRouteHandler {
  constructor(
    private readonly getStore: () => Pick<MediaStore, 'getMetadata' | 'readVariant' | 'ownerSourceDetails'>,
    /** Lazily downloads and verifies a second-device replica before any read. */
    private readonly resolveReplica: (id: string) => Promise<void> = async () => {},
    private readonly canReadOriginal: (id: string) => boolean = () => true,
  ) { super(); }

  setupRoutes(app: express.Application): void {
    // Registered before /api/media/:id, which would otherwise claim "status".
    app.get('/api/media/status', this.guard, this.getStatus);
    app.get('/api/media/:id', this.guard, this.getMetadata);
    // Registered before the variant route, which would otherwise claim it.
    app.get('/api/media/:id/details', this.guard, this.getOwnerDetails);
    app.get('/api/media/:id/:variant', this.guard, this.getVariant);
  }

  private guard = (req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (!isTrustedMediaRead(req)) {
      sendJsonWithoutCacheValidators(res, 403, { error: 'Forbidden', code: 'unauthorized_owner' });
      return;
    }
    next();
  };

  private requireSource(id: string): void {
    if (!this.canReadOriginal(id)) throw new MediaError('media_not_found');
  }

  // Async handlers make both synchronous database errors and asynchronous I/O
  // use the bounded error response below, never BaseRouteHandler's raw error.
  private getMetadata = this.wrapHandler(async (req, res): Promise<void> => {
    const id = assertMediaId(req.params.id);
    this.requireSource(id);
    await this.resolveReplica(id);
    this.requireSource(id);
    // Generic metadata never reads provenance: polls stay cheap and a bad
    // provenance row cannot break readiness. Source details are /details only.
    const metadata = this.getStore().getMetadata(id);
    if (metadata.id !== id || metadata.state === 'deleted') throw new MediaError('media_not_found');
    sendJsonWithoutCacheValidators(res, 200, safeMetadata(metadata));
  });

  /**
   * Batch readiness for one gallery strip: `?ids=<uuid>,<uuid>` (at most
   * MEDIA_STATUS_MAX_IDS) answers `{ attachments: [{ id, state }] }`. Reason it
   * exists: My Work's first paint can hold dozens of cards with four
   * thumbnails each, and one GET /api/media/:id per image would queue that many
   * requests before any image shows. Like that route, it first resolves
   * second-device replicas, so a hosted viewer's thumbnails become ready.
   */
  private getStatus = this.wrapHandler(async (req, res): Promise<void> => {
    const ids = statusIds(req.query.ids);
    await Promise.all(ids.map(async id => {
      try {
        if (this.canReadOriginal(id)) await this.resolveReplica(id);
      } catch (error) {
        // The replica stays a placeholder and reads as pending; the gallery
        // rechecks on its bounded schedule. Only the bounded code is logged.
        const code = error instanceof MediaError ? error.code : 'storage_unavailable';
        if (code !== 'media_not_ready') logger.warn('HTTP', 'Media replica resolution failed', { code });
      }
    }));
    const store = this.getStore();
    const attachments = ids.map(id => {
      try {
        this.requireSource(id);
        const metadata = store.getMetadata(id);
        return { id, state: metadata.id === id ? statusOf(metadata.state) : 'deleted' };
      } catch (error) {
        if (error instanceof MediaError && error.code === 'media_not_found') return { id, state: 'deleted' as const };
        throw error;
      }
    });
    sendJsonWithoutCacheValidators(res, 200, { attachments });
  });

  /**
   * Owner-only provenance, including the trusted local file locator when one
   * exists. It sits behind the same loopback/own-page guard as the pixels and
   * is fetched only on an explicit viewer request, never by a feed.
   */
  private getOwnerDetails = this.wrapHandler(async (req, res): Promise<void> => {
    const id = assertMediaId(req.params.id);
    this.requireSource(id);
    const store = this.getStore();
    const metadata = store.getMetadata(id);
    if (metadata.id !== id || metadata.state === 'deleted') throw new MediaError('media_not_found');
    const details = store.ownerSourceDetails(id);
    sendJsonWithoutCacheValidators(res, 200, {
      id: details.id, platform: details.platform, sourceShape: details.sourceShape,
      sourceLocatorPath: details.sourceLocatorPath, sourceAvailability: details.sourceAvailability,
    });
  });

  private getVariant = this.wrapHandler(async (req, res): Promise<void> => {
    const id = assertMediaId(req.params.id);
    const variant = req.params.variant;
    if (variant !== 'viewer' && variant !== 'llm') throw new MediaError('invalid_manifest');
    this.requireSource(id);
    await this.resolveReplica(id);
    this.requireSource(id);
    const store = this.getStore();
    const metadata = store.getMetadata(id);
    if (metadata.id !== id || metadata.state === 'deleted') throw new MediaError('media_not_found');
    if (metadata.state !== 'ready') throw new MediaError('media_not_ready');
    const bytes = await store.readVariant(id, variant);
    // Recheck after I/O so a deletion that won while the read was pending
    // cannot return a now-tombstoned attachment.
    this.requireSource(id);
    const current = store.getMetadata(id);
    if (current.id !== id || current.state === 'deleted') throw new MediaError('media_not_found');
    if (current.state !== 'ready') throw new MediaError('media_not_ready');
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Content-Length', bytes.byteLength);
    res.end(bytes);
  });

  protected override handleError(res: Response, error: Error): void {
    const code: MediaErrorCode = error instanceof MediaError && isMediaErrorCode(error.code)
      ? error.code : 'storage_unavailable';
    const status = code === 'invalid_manifest' ? 400 : code === 'media_not_found' ? 404
      : code === 'media_not_ready' ? 409 : 503;
    // Only the bounded code is logged: storage errors can contain paths.
    if (status === 503) logger.warn('HTTP', 'Media request failed', { code });
    if (!res.headersSent) sendJsonWithoutCacheValidators(res, status, { error: 'Media request failed', code });
  }
}
