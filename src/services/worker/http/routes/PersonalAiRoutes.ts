// SPDX-License-Identifier: Apache-2.0
/**
 * The personal AI page and the files behind it, over HTTP. The page at /me and
 * `npx claude-mem me` both come through here. Only this computer is answered,
 * and in a browser only the page itself.
 */
import express, { NextFunction, Request, Response } from 'express';
import { readFileSync } from 'fs';
import { z } from 'zod';
import { extname } from 'path';
import { filmPath, folderProblem, personalAiDir, PHOTO_MAX_BYTES, PICTURE_TYPES, picturePath, PICTURES_PATH } from '../../../personal-ai/folder.js';
import { isPainting } from '../../../personal-ai/painting.js';
import { createPersonalAiService, PERSONAL_AI_MENU, type PersonalAiService } from '../../../personal-ai/service.js';
import { createTopOfMindLink } from '../../../personal-ai/top-of-mind-link.js';
import type { TopOfMindStore } from '../../../top-of-mind/top-of-mind.js';
import { noteUserSettingsSaved } from '../../../../shared/context-invalidation.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { updateSettingsDocument } from '../../../../shared/settings-document.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { loadRedactionConfig } from '../../../../utils/redaction.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { lazyUiHtml, sendUiMissingPage } from './ViewerRoutes.js';
import { workViewLoopbackOnly } from './WorkViewRoutes.js';

/** The page loads its own files and nothing else. blob: is the photo the owner just picked. */
const PAGE_POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self'; frame-src https://www.youtube-nocookie.com; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const fileBody = z.object({ text: z.string().max(2_000_000), rev: z.string().max(64).optional() });
const pageBody = z.object({ seen: z.unknown(), notes: z.unknown(), photos: z.unknown(), hidden: z.unknown() }).partial();
const usedBody = z.object({ entry: z.string().min(1).max(200), kind: z.string().max(40) });
const lookBody = z.object({ look: z.string().max(200) });
const readyBody = z.object({
  story: z.string().min(1).max(200),
  page: z.array(z.object({ title: z.string().max(200), name: z.string().max(200), id: z.string().max(200) })).max(500),
}).partial();
const likeBody = z.object({ id: z.string().min(1).max(200).refine(id => !['__proto__', 'constructor', 'prototype'].includes(id)), on: z.boolean() });
const takeDownBody = z.object({ story: z.string().min(1).max(200) });
const syncBody = z.object({ off: z.boolean().optional() });

const STATUS = { 'not-started': 404, broken: 422, 'bad-name': 400, 'not-a-picture': 400, 'too-big': 413 } as const;
const WORDS = {
  'not-started': 'There is no personal AI folder yet. Run npx claude-mem me start.',
  broken: 'A file in the folder can’t be read, so nothing was written over it.',
  'bad-name': 'That isn’t the id of an entry.',
  'not-a-picture': 'That isn’t a picture we can use.',
  'too-big': 'That photo is too big.',
} as const;

/** Other websites, and other pages on this computer, get nothing. */
function onlyOurPage(req: Request, res: Response, next: NextFunction): void {
  const read = req.method === 'GET' || req.method === 'HEAD';
  const refused = read ? isForeignBrowserRead(req) : isForeignLoopbackBrowserWrite(req) || req.get('sec-fetch-site') === 'cross-site' || req.get('x-personal-ai') !== '1';
  if (refused) {
    res.status(403).json({ error: 'Only the personal AI page on this computer can do that.' });
    return;
  }
  res.setHeader('Cache-Control', 'no-store');
  next();
}

export interface PersonalAiTopOfMind { store: () => TopOfMindStore; written: () => void }

function defaultService({ store, written }: PersonalAiTopOfMind): PersonalAiService {
  return createPersonalAiService({
    dir: () => personalAiDir(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)),
    topOfMind: createTopOfMindLink({ store, written, menu: () => PERSONAL_AI_MENU }),
    hidePasswords: () => {
      const { status } = updateSettingsDocument(USER_SETTINGS_PATH, { CLAUDE_MEM_REDACT_GENERIC_ENABLED: 'true' });
      if (status !== 'refused') noteUserSettingsSaved();
    },
    hidesPasswords: () => {
      const { enabled, genericEnabled } = loadRedactionConfig(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH) as unknown as Record<string, string>);
      return enabled && genericEnabled === true;
    },
  });
}

export class PersonalAiRoutes extends BaseRouteHandler {
  private readonly service: PersonalAiService;
  private readonly pages = new Set<Response>();

  constructor(topOfMind: PersonalAiTopOfMind, service?: PersonalAiService, private readonly pageHtml = lazyUiHtml('personal-ai/index.html')) {
    super();
    this.service = service ?? defaultService(topOfMind);
  }

  /**
   * A file error names the file, and a picture is named after a person. Only
   * the kind of error goes on to the log and to error tracking.
   */
  private guarded(handler: (req: Request, res: Response) => void | Promise<void>): (req: Request, res: Response) => void {
    return this.wrapHandler(async (req, res) => {
      try { await handler(req, res); }
      catch (error) {
        const { code, name } = error as NodeJS.ErrnoException;
        throw new Error(`Personal AI could not do that (${code ?? name ?? 'unknown'})`);
      }
    });
  }

  setupRoutes(app: express.Application): void {
    app.get('/me', workViewLoopbackOnly, this.handlePage);
    // Before any body is read.
    app.use('/api/me', workViewLoopbackOnly, onlyOurPage);
    app.get('/api/me/state', this.handleState);
    app.get('/api/me/watch', this.handleWatch);
    app.post('/api/me/start', this.handleStart);
    app.get('/api/me/file/:name', this.handleReadFile);
    app.put('/api/me/file/:name', validateBody(fileBody), this.handleWriteFile);
    app.patch('/api/me/page', validateBody(pageBody), this.handlePatchPage);
    app.post('/api/me/photo', express.raw({ type: 'image/*', limit: PHOTO_MAX_BYTES }), this.handlePhoto);
    app.get(`${PICTURES_PATH}:file`, this.handlePicture);
    app.get('/api/me/films/:id', this.handleFilm);
    app.post('/api/me/used', validateBody(usedBody), this.handleUsed);
    app.post('/api/me/look', validateBody(lookBody), this.handleLook);
    app.post('/api/me/paint', this.handlePaint);
    app.post('/api/me/sync', validateBody(syncBody), this.handleSync);
    app.get('/api/me/sharing', this.handleSharing);
    app.post('/api/me/sharing/ready', validateBody(readyBody), this.handleSharingReady);
    app.post('/api/me/sharing/like', validateBody(likeBody), this.handleSharingLike);
    app.post('/api/me/sharing/take-down', validateBody(takeDownBody), this.handleSharingTakeDown);
  }

  /** Open pages, and a painting run: Claude-Mem shouldn't stop for being idle meanwhile. */
  getClientCount(): number {
    return this.pages.size + (isPainting(this.service.painting()) ? 1 : 0);
  }

  /** Ends the open pages, the watcher and a painting run. */
  async close(): Promise<void> {
    for (const page of this.pages) page.end();
    this.pages.clear();
    await this.service.close();
  }

  private handlePage = this.wrapHandler((_req: Request, res: Response): void => {
    const html = this.pageHtml();
    if (!html) {
      sendUiMissingPage(res, 'Personal AI');
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', PAGE_POLICY);
    res.setHeader('X-Frame-Options', 'DENY');
    // Links go to the owner's mail and to photographers. Neither needs to know where from.
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.send(html);
  });

  private handleState = this.guarded(async (_req: Request, res: Response): Promise<void> => {
    res.json(await this.service.state());
  });

  private handleWatch = this.guarded((_req: Request, res: Response): void => {
    const stop = this.service.watch(() => { res.write('data: changed\n\n'); });
    if (!stop) {
      res.status(404).json({ error: WORDS['not-started'] });
      return;
    }
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(': hello\n\n');
    this.pages.add(res);
    const cleanup = (): void => { stop(); this.pages.delete(res); };
    res.on('close', cleanup);
    res.on('error', () => { cleanup(); res.destroy(); });
  });

  private handleStart = this.guarded(async (_req: Request, res: Response): Promise<void> => {
    const started = this.service.start();
    // The onboarding offers these pictures first to somebody whose plan has them.
    if (started.ok) res.json({ ...started, planPaints: await this.service.planPaints() });
    else res.status(400).json(started);
  });

  private handleReadFile = this.guarded((req: Request, res: Response): void => {
    const name = req.params.name;
    if (name !== 'me' && name !== 'choices') { this.notFound(res, 'No such file'); return; }
    const file = this.service.readFile(name);
    if (file) res.json(file);
    else this.refuse(res, 'not-started');
  });

  private handleWriteFile = this.guarded((req: Request, res: Response): void => {
    const name = req.params.name;
    if (name !== 'me' && name !== 'choices') { this.notFound(res, 'No such file'); return; }
    const done = this.service.writeFile(name, req.body as z.infer<typeof fileBody>);
    if (done.ok) res.json({ rev: done.rev });
    else if (done.why === 'conflict') res.status(409).json({ text: done.text, rev: done.rev });
    else this.refuse(res, done.why);
  });

  private handlePatchPage = this.guarded((req: Request, res: Response): void => {
    const done = this.service.patchPage(req.body);
    if (done.ok) res.json({ ok: true });
    else this.refuse(res, done.why);
  });

  private handlePhoto = this.guarded((req: Request, res: Response): void => {
    const id = typeof req.query.for === 'string' ? req.query.for : '';
    const done = this.service.savePhoto(id, Buffer.isBuffer(req.body) ? req.body : new Uint8Array());
    if (done.ok) res.json({ src: done.src });
    else this.refuse(res, done.why);
  });

  private handlePicture = this.guarded((req: Request, res: Response): void => {
    const path = picturePath(this.service.dir(), this.toStringParam(req.params.file));
    if (!path) { this.notFound(res, 'No such picture'); return; }
    res.setHeader('Content-Type', PICTURE_TYPES[extname(path).slice(1) as keyof typeof PICTURE_TYPES] ?? 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.send(readFileSync(path));
  });

  private handleFilm = this.guarded(async (req: Request, res: Response): Promise<void> => {
    const path = filmPath(this.service.dir(), this.toStringParam(req.params.id));
    if (!path) { this.notFound(res, 'No such film'); return; }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-cache');
    // In stretches, as a video player asks for it. Somebody who stops watching isn't an error.
    await new Promise<void>((done, failed) => {
      res.sendFile(path, { dotfiles: 'allow', cacheControl: false }, error => { if (error && !res.headersSent) failed(error); else done(); });
    });
  });

  private handleUsed = this.guarded((req: Request, res: Response): void => {
    const { entry, kind } = req.body as z.infer<typeof usedBody>;
    this.service.used(entry, kind);
    res.json({ ok: true });
  });

  private handleLook = this.guarded(async (req: Request, res: Response): Promise<void> => {
    res.json(await this.service.look((req.body as z.infer<typeof lookBody>).look) ?? {});
  });

  private handlePaint = this.guarded(async (_req: Request, res: Response): Promise<void> => {
    const painting = await this.service.paint();
    if (painting) res.json({ painting });
    else res.status(400).json({ error: 'Choose My ChatGPT or My own image key first, on the Privacy tab.' });
  });

  private handleSync = this.guarded((req: Request, res: Response): void => {
    if ((req.body as z.infer<typeof syncBody>).off) {
      res.json({ turnedOff: this.service.syncOff() });
      return;
    }
    const synced = this.service.sync();
    if (synced) res.json(synced);
    else this.refuse(res, 'not-started');
  });

  private handleSharing = this.guarded(async (_req: Request, res: Response): Promise<void> => {
    const now = await this.service.sharing.look();
    if (now) res.json(now);
    else this.refuse(res, 'broken');
  });

  /** An empty answer: that story is locked, so it stays here. */
  private handleSharingReady = this.guarded((req: Request, res: Response): void => {
    res.json(this.service.sharing.ready(req.body as z.infer<typeof readyBody>) ?? {});
  });

  private handleSharingLike = this.guarded(async (req: Request, res: Response): Promise<void> => {
    const { id, on } = req.body as z.infer<typeof likeBody>;
    res.json({ ok: await this.service.sharing.like(id, on) });
  });

  private handleSharingTakeDown = this.guarded(async (req: Request, res: Response): Promise<void> => {
    res.json({ ok: await this.service.sharing.takeDown((req.body as z.infer<typeof takeDownBody>).story) });
  });

  private refuse(res: Response, why: keyof typeof STATUS): void {
    const problem = why === 'not-started' ? folderProblem(this.service.dir()) : null;
    res.status(problem ? 400 : STATUS[why]).json({ error: problem ?? WORDS[why] });
  }
}
