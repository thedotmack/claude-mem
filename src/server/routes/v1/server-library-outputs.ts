import { Router, type Request, type RequestHandler, type Response } from 'express';
import { serverLibraryReceipt } from '../../../shared/library-output-identity.js';
import { serverLibraryRegistration } from '../../../shared/library-outputs.js';
import { LIBRARY_REPRESENTATION_MAX_BYTES } from '../../../shared/library-representation.js';
import { LibraryVersionConflict, PostgresLibraryOutputs, type LibraryScope } from '../../../storage/postgres/library-outputs.js';
import { libraryUploadManifest, LibraryUploadReceiver } from '../../../services/media/library-upload.js';
import type { PostgresPool } from '../../../storage/postgres/pool.js';

function scopeFor(req: Request, project: unknown): LibraryScope | null {
  const auth = req.authContext;
  if (!auth?.teamId || typeof project !== 'string' || !project || project.length > 256 ||
      (auth.projectId && auth.projectId !== project)) return null;
  return { projectId: project, teamId: auth.teamId, apiKeyId: auth.apiKeyId };
}

function uploadEnabled() {
  return process.env.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED === 'true' && process.env.CLAUDE_MEM_DELIVERABLES_ENABLED !== 'false';
}

function route(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next) => { fn(req, res).catch(next); };
}

export function serverLibraryOutputs(pool: PostgresPool, readAuth: RequestHandler[], writeAuth: RequestHandler[]) {
  const router = Router();
  const store = new PostgresLibraryOutputs(pool);
  const register = (prepare: boolean) => route(async (req, res) => {
    const scope = scopeFor(req, req.body?.projectId);
    if (!scope) { res.sendStatus(403); return; }
    if (process.env.CLAUDE_MEM_DELIVERABLES_ENABLED === 'false') { res.sendStatus(403); return; }
    const parsed = serverLibraryRegistration.safeParse(req.body?.payload);
    if (!parsed.success || (prepare && (parsed.data.files.length !== 1 || !parsed.data.files[0].representation))) {
      res.status(400).json({error:'Invalid Library registration'}); return;
    }
    let rows;
    try {
      rows = await store.register(scope, parsed.data);
    } catch (error) {
      if (!(error instanceof LibraryVersionConflict)) throw error;
      res.sendStatus(409);
      return;
    }
    if (!rows) { res.sendStatus(404); return; }
    res.json(prepare ? {registered:true, available:rows[0].stored, upload:uploadEnabled() && !rows[0].stored,
      maxBytes:uploadEnabled() ? LIBRARY_REPRESENTATION_MAX_BYTES : 0} : {registered:true, items:rows, receipt: serverLibraryReceipt(scope.projectId,req.body.payload)});
  });
  router.post('/', writeAuth, register(false));
  router.post('/prepare', writeAuth, register(true));

  const receiver = new LibraryUploadReceiver();
  router.put('/content/:sha256', writeAuth, route(async (req,res) => {
    const scope = scopeFor(req,req.query.projectId);
    if (!scope || !uploadEnabled()) { res.sendStatus(403); return; }
    const payload = libraryUploadManifest(req,serverLibraryRegistration);
    const declared = payload?.files[0].representation;
    if (!payload || !declared || req.params.sha256 !== declared.sha256) { res.sendStatus(400); return; }
    if (!(await store.expectsBytes(scope, payload))) { res.sendStatus(404); return; }
    await receiver.receive(req, res, declared.bytes, async bytes => {
      if (!uploadEnabled()) return 403;
      return await store.attach(scope, payload, bytes) ? 204 : 422;
    });
  }));

  router.use(readAuth);
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'private, no-store'); next(); });
  router.get('/', route(async (req,res) => {
    const scope = scopeFor(req,req.query.projectId);
    if (!scope) { res.sendStatus(403); return; }
    const limit = Number(req.query.limit ?? 50);
    let before: {at:number;id:string} | null = null;
    if (req.query.beforeAt !== undefined || req.query.beforeId !== undefined) {
      const at = Number(req.query.beforeAt), id = req.query.beforeId;
      if (!Number.isSafeInteger(at) || at < 0 || typeof id !== 'string' || !/^asset_[a-f0-9]{64}$/.test(id)) {
        res.sendStatus(400); return;
      }
      before = {at,id};
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) { res.sendStatus(400); return; }
    res.json(await store.list(scope,before,limit));
  }));
  router.get('/:id', route(async (req,res) => {
    const scope = scopeFor(req,req.query.projectId);
    if (!scope) { res.sendStatus(403); return; }
    const item = await store.detail(scope,String(req.params.id));
    if (!item) { res.sendStatus(404); return; }
    res.json(item);
  }));
  router.get('/:id/request', route(async (req,res) => {
    const scope = scopeFor(req,req.query.projectId);
    if (!scope) { res.sendStatus(403); return; }
    const source = await store.request(scope,String(req.params.id));
    if (!source) { res.sendStatus(404); return; }
    res.json(source);
  }));
  router.get('/:id/content', route(async (req,res) => {
    const scope = scopeFor(req,req.query.projectId);
    if (!scope) { res.sendStatus(403); return; }
    const found = await store.content(scope,String(req.params.id));
    if (!found) { res.sendStatus(404); return; }
    res.type(found.representation.mimeType);
    res.set({'X-Content-Type-Options':'nosniff', 'Content-Security-Policy':"sandbox; default-src 'none'",
      'Content-Disposition':`attachment; filename="preview.${found.representation.extension}"`});
    res.send(found.bytes);
  }));
  return router;
}
