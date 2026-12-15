import { createHmac } from 'node:crypto';
import { libraryOutputIdentity } from '../../../../shared/library-output-identity.js';
import { libraryUploadManifest, LibraryUploadReceiver } from '../../../media/library-upload.js';
import express, { type Application, type NextFunction, type Request, type Response } from 'express';
import { remoteLibraryOutputs } from '../../../../shared/library-outputs.js';
import { LIBRARY_REPRESENTATION_MAX_BYTES } from '../../../../shared/library-representation.js';
import { safeEqualSecret } from '../../../../shared/local-api-token.js';
import { remoteHookSpoolToken } from '../../../../shared/hook-spool-remote.js';
import type { SessionStore } from '../../../sqlite/SessionStore.js';
import { acceptsLiveInspectionProof, attachLibraryRepresentation, libraryUploadTarget, registerLibraryOutputs, type LibraryPolicy } from '../../../work-view/library-registration.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isTrustedMediaRead } from './MediaRoutes.js';

/** Hooks may submit inspection proof from our loopback worker or through
 * authenticated direct ingestion. A proxy or browser cannot confer either grant. */
export function trustedLibraryBinding(req: Request, configuredToken: string, binding: string): string | null {
  if (Object.keys(req.headers).some(header => header === 'origin' || header === 'referer' || header === 'sec-fetch-site' ||
      header === 'forwarded' || header === 'x-real-ip' || header.startsWith('x-forwarded-'))) return null;
  const authorization = req.get('authorization');
  if (authorization === undefined) return isTrustedMediaRead(req) ? binding : null;
  const token = remoteHookSpoolToken(configuredToken);
  if (!token || !safeEqualSecret(authorization, 'Bearer ' + token)) return null;
  // Rotating the shared secret invalidates outstanding remote inspection grants.
  return createHmac('sha256',token).update('library-submit/' + binding).digest('hex');
}

export class LibraryMediaRoutes extends BaseRouteHandler {
  private readonly receiver = new LibraryUploadReceiver();
  constructor(private readonly store: () => SessionStore, private readonly policy: () => LibraryPolicy,
    private readonly token: () => string, private readonly notify: () => void,
    private readonly verified?: (id:number,bytes?:Buffer) => void|Promise<void>) { super(); }

  private guard = (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control','private, no-store');
    if (req.headers.origin || req.headers.referer || req.headers['sec-fetch-site']) { res.sendStatus(403); return; }
    const token = remoteHookSpoolToken(this.token());
    if (isTrustedMediaRead(req) || (token && safeEqualSecret(req.get('authorization') ?? '', 'Bearer '+token))) next();
    else res.sendStatus(401);
  };

  setupRoutes(app: Application) {
    app.post('/api/library-media/prepare',this.guard,express.json({limit:'16kb',inflate:false}),this.wrapHandler(async(req,res) => {
      const data = remoteLibraryOutputs.safeParse(req.body?.payload);
      if (!data.success || data.data.files.length !== 1) { res.sendStatus(400); return; }
      if (data.data.inspectionBinding) {
        const binding=trustedLibraryBinding(req,this.token(),data.data.inspectionBinding);
        if (!binding) { res.sendStatus(403); return; }
        data.data.inspectionBinding=binding;
      }
      const store = this.store(), policy = this.policy();
      const result = registerLibraryOutputs(store,data.data,policy,true);
      const target = result.registered && libraryUploadTarget(store,data.data,policy);
      if (result.registered) this.notify();
      const file=data.data.files[0];
      if (result.registered && file.failureCode && !file.representation && this.verified) {
        const key=libraryOutputIdentity(data.data,file,policy.principal.deviceId).id;
        const row=store.db.query<{id:number},[string]>('SELECT deliverable_id AS id FROM library_source_refs WHERE asset_id=?').get(key);
        if (row && acceptsLiveInspectionProof(store,row.id,data.data.inspectionBinding)) await this.verified(row.id);
      }
      res.json({upload: !!target && !target.row.stored_hash,registered: !!result.registered,available: !!target && !!target.row.stored_hash,maxBytes:policy.media ? LIBRARY_REPRESENTATION_MAX_BYTES : 0});
    }));
    app.put('/api/library-media/content/:sha256',this.guard,this.wrapHandler(async(req,res) => {
      const payload = libraryUploadManifest(req);
      if (!payload) { res.sendStatus(400); return; }
      const submittedBinding=payload.inspectionBinding;
      if (submittedBinding) {
        const binding=trustedLibraryBinding(req,this.token(),submittedBinding);
        if (!binding) { res.sendStatus(403); return; }
        payload.inspectionBinding=binding;
      }
      const store = this.store();
      const target = libraryUploadTarget(store,payload,this.policy());
      if (!target || target.manifest.sha256 !== req.params.sha256) { res.sendStatus(404); return; }
      if (target.row.stored_hash) { res.sendStatus(204); return; }
      await this.receiver.receive(req,res,target.manifest.bytes,async body => {
        if (submittedBinding && trustedLibraryBinding(req,this.token(),submittedBinding)!==payload.inspectionBinding) return 403;
        const attached = attachLibraryRepresentation(store,payload,body,this.policy());
        if (!attached) return 422;
        if (attached.inserted) { this.notify(); await this.verified?.(attached.id,body); }
        return 204;
      });
    }));
  }
}
