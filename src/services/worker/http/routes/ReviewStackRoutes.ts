import type { Database } from 'bun:sqlite';
import type { Application, Request, Response } from 'express';
import type { ReviewStackSnapshot } from '../../../../shared/review-stack.js';
import { getRedactionConfig } from '../../../../utils/redaction.js';
import { stripMemoryTags } from '../../../../utils/tag-stripping.js';
import {
  automaticReviewCards, automaticReviewSources, prepareReviewStackWrite, renderReviewStack, reviewStackImage, reviewStackPage, ReviewStackError,
} from '../../../work-view/review-stack.js';
import type { WorkViewSnapshot } from '../../../work-view/data-source.mjs';
import type { FeedPrincipal } from '../../../work-view/feed-reader.js';
import { decorateLocalDeliverableCards, libraryReviewCards } from '../../../work-view/automatic-deliverable-reviews.js';
import { createSharedRecordReader, publishSharedRecords, readSharedRecordValue } from '../../../work-view/shared-record-store.mjs';
import { isSharedProjectionValue } from '../../../work-view/shared-projection.mjs';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { requireWorkViewOrigin, requireWorkViewReadOrigin, workViewLoopbackOnly } from './WorkViewRoutes.js';

const stackPath = '/api/work-view/review-stack';
// Callers pass the loopback host guard. Include the worker's actual port in both tool results.
const deckUrl = (req: Request) => `${req.protocol}://${req.get('host')}/?view=review-stack`;

function validateReviewValue(...args: Parameters<typeof isSharedProjectionValue>): boolean {
  if (!isSharedProjectionValue(...args)) {
    throw new ReviewStackError(400, 'Add enough visible text to review this item after private sections are removed.');
  }
  return true;
}

/** Review data belongs to this installation. Cloud Sync transfers its reserved rows only when shared My Work is enabled. */
export class ReviewStackRoutes extends BaseRouteHandler {
  private readonly readRecords;
  private rendered?: { sourceRevision: string; workRevision?: string | number; redactionKey: string; snapshot: ReviewStackSnapshot };

  constructor(private readonly db: Database, private readonly deviceId: string, private readonly notify: () => void,
    private readonly readWork?: () => Promise<WorkViewSnapshot>,
    private readonly principal?: () => FeedPrincipal) {
    super();
    this.readRecords = createSharedRecordReader(db, { deviceId, validateValue: validateReviewValue, reviewStack: 'metadata', excludeFeed: true });
  }

  setupRoutes(app: Application): void {
    app.get(stackPath, workViewLoopbackOnly, requireWorkViewReadOrigin, this.stackHandler(async (req, res) => {
      if (req.query.cursor !== undefined && typeof req.query.cursor !== 'string') {
        this.badRequest(res, 'Invalid review stack cursor.'); return;
      }
      // All cursor pages in a read share one revision. Keep their rendered metadata, which includes only image URLs.
      const work = await this.readWork?.();
      const { records, revision } = this.readRecords();
      const policy = getRedactionConfig();
      const principal = this.principal?.();
      // A revoked prompt, local file erasure or grant change may occur without a Review Stack write.
      const databaseVersion = principal && this.db.query<{v:number;n:number},[]>(
        'SELECT data_version AS v,total_changes() AS n FROM pragma_data_version').get();
      const redactionKey = JSON.stringify([policy.enabled && policy,principal,databaseVersion]);
      if (this.rendered?.sourceRevision !== revision || this.rendered.workRevision !== work?.revision || this.rendered.redactionKey !== redactionKey) {
        const snapshot = renderReviewStack(records.values(), {
          automaticCards: [...(work ? automaticReviewCards(work,{localFiles:true}) : []),
            ...(principal ? libraryReviewCards(this.db,principal) : [])],
          automaticSources: work ? automaticReviewSources(work) : [],
          thumbnailUrl: (id, imageHash) => `${stackPath}/media/${encodeURIComponent(id)}?revision=${imageHash}`,
          redactText: stripMemoryTags,
        });
        this.rendered = { sourceRevision: revision, workRevision: work?.revision, redactionKey, snapshot };
      }
      if (req.query.summary === '1') {
        res.json({ deckUrl: deckUrl(req), itemCount: this.rendered.snapshot.cards.filter(card => !card.historical).length });
        return;
      }
      const page = reviewStackPage(this.rendered.snapshot, req.query.cursor);
      res.json({ ...page, cards: decorateLocalDeliverableCards(this.db, page.cards) });
    }));

    app.get(`${stackPath}/media/:id`, workViewLoopbackOnly, requireWorkViewReadOrigin, this.stackHandler((req, res) => {
      const revision = req.query.revision;
      if (revision !== undefined && (typeof revision !== 'string' || revision.length !== 64 || /[^a-f0-9]/u.test(revision))) {
        this.badRequest(res, 'Invalid review image revision.'); return;
      }
      // Warm the committed reader before opening our transaction. The reader checks its revision again under the lock.
      // Only its own read transaction can cache newly verified rows; a caller's transaction might roll back.
      this.readRecords();
      const image = this.db.transaction(() => reviewStackImage(
        this.readRecords().records.values(), this.toStringParam(req.params.id),
        head => readSharedRecordValue(this.db, this.deviceId, head), revision,
      ))();
      if (!image) { this.notFound(res, 'Review image not found.'); return; }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.type(image.mimeType).send(Buffer.from(image.bytes));
    }));

    for (const operation of ['import', 'action'] as const) {
      app.post(`${stackPath}/${operation}`, workViewLoopbackOnly, requireWorkViewOrigin, this.stackHandler(async (req, res) => {
        const id = req.get('Idempotency-Key');
        if (!id) { this.badRequest(res, 'Include an Idempotency-Key for this review change.'); return; }
        if (operation==='action' && req.body?.action==='approve' && (!req.get('origin') || !this.principal)) {
          res.status(403).json({error:'Open this version in your Review Stack to approve it.'}); return;
        }
        const work = operation === 'action' && req.body?.action!=='approve' ? await this.readWork?.() : undefined;
        const automaticCards = work ? automaticReviewCards(work, { localFiles: true }) : [];
        const automaticSources = work ? automaticReviewSources(work) : [];
        this.readRecords();
        // The read, state changes and replay receipt commit under the same SQLite writer lock.
        const { result, changed } = this.db.transaction(() => {
          if (operation==='action' && this.principal) automaticCards.push(...libraryReviewCards(this.db,this.principal()));
          const write = prepareReviewStackWrite(this.readRecords().records.values(), operation, req.body, id, Date.now(), {
            reviewerId:operation==='action' && req.body?.action==='approve' ? this.principal?.().readerId : undefined,
            automaticCards, automaticSources, redactText: stripMemoryTags,
          });
          const { changed } = publishSharedRecords(this.db, {
            deviceId: this.deviceId, project: '__my_work__', reader: this.readRecords,
            validateValue: validateReviewValue, updates: write.updates,
          });
          return { result: write.result, changed };
        }).immediate();
        if (changed) this.notify();
        res.json(operation === 'import' ? { ...result, deckUrl: deckUrl(req) } : result);
      }));
    }
  }

  private stackHandler(handler: (req: Request, res: Response) => void | Promise<void>) {
    return this.wrapHandler(async (req, res) => {
      res.setHeader('Cache-Control', 'private, no-store');
      try { await handler(req, res); }
      catch (error) {
        if (error instanceof ReviewStackError) { res.status(error.status).json({ error: error.message }); return; }
        throw error;
      }
    });
  }
}
