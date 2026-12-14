import { libraryUploadManifest, LibraryUploadReceiver } from '../../../media/library-upload.js';
import express, { type Application, type NextFunction, type Request, type Response } from 'express';
import { remoteLibraryOutputs } from '../../../../shared/library-outputs.js';
import { LIBRARY_REPRESENTATION_MAX_BYTES } from '../../../../shared/library-representation.js';
import { safeEqualSecret } from '../../../../shared/local-api-token.js';
import { remoteHookSpoolToken } from '../../../../shared/hook-spool-remote.js';
import type { SessionStore } from '../../../sqlite/SessionStore.js';
import { attachLibraryRepresentation, libraryUploadTarget, registerLibraryOutputs, type LibraryPolicy } from '../../../work-view/library-registration.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isTrustedMediaRead } from './MediaRoutes.js';

export class LibraryMediaRoutes extends BaseRouteHandler {
  private readonly receiver = new LibraryUploadReceiver();
  constructor(private readonly store: () => SessionStore, private readonly policy: () => LibraryPolicy,
    private readonly token: () => string, private readonly notify: () => void,
    private readonly verified?: (id:number) => void) { super(); }

  private guard = (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control','private, no-store');
    if (req.headers.origin || req.headers.referer || req.headers['sec-fetch-site']) { res.sendStatus(403); return; }
    const token = remoteHookSpoolToken(this.token());
    if (isTrustedMediaRead(req) || (token && safeEqualSecret(req.get('authorization') ?? '', 'Bearer '+token))) next();
    else res.sendStatus(401);
  };

  setupRoutes(app: Application) {
    app.post('/api/library-media/prepare',this.guard,express.json({limit:'16kb',inflate:false}),this.wrapHandler((req,res) => {
      const data = remoteLibraryOutputs.safeParse(req.body?.payload);
      if (!data.success || data.data.files.length !== 1) { res.sendStatus(400); return; }
      const store = this.store(), policy = this.policy();
      const result = registerLibraryOutputs(store,data.data,policy);
      const target = result.registered && libraryUploadTarget(store,data.data,policy);
      if (result.registered) this.notify();
      res.json({upload: !!target && !target.row.stored_hash,registered: !!result.registered,available: !!target && !!target.row.stored_hash,maxBytes:policy.media ? LIBRARY_REPRESENTATION_MAX_BYTES : 0});
    }));
    app.put('/api/library-media/content/:sha256',this.guard,this.wrapHandler(async(req,res) => {
      const payload = libraryUploadManifest(req);
      if (!payload) { res.sendStatus(400); return; }
      const store = this.store();
      const target = libraryUploadTarget(store,payload,this.policy());
      if (!target || target.manifest.sha256 !== req.params.sha256) { res.sendStatus(404); return; }
      if (target.row.stored_hash) { res.sendStatus(204); return; }
      await this.receiver.receive(req,res,target.manifest.bytes,body => {
        const attached = attachLibraryRepresentation(store,payload,body,this.policy());
        if (!attached) return 422;
        if (attached.inserted) { this.notify(); this.verified?.(attached.id); }
        return 204;
      });
    }));
  }
}
