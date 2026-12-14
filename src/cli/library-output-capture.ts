import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { type LibraryOutput, type LibraryOutputsPayload } from '../shared/library-outputs.js';
import { acceptsLibraryEventVersion, claimDeclarationCallIdentity } from '../shared/library-output-receipts.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { resolveDataDir, USER_SETTINGS_PATH } from '../shared/paths.js';
import { isSensitiveFilePath } from '../shared/sensitive-file-path.js';
import { normalizePlatformSource } from '../shared/platform-source.js';
import { SettingsDefaultsManager } from '../shared/SettingsDefaultsManager.js';
import { isMediaErrorCode, MediaError } from '../shared/media-contract.js';
import type { ReturnedImage } from '../shared/deliverables-transcript.js';
import { decodeInlineCandidate } from '../shared/media-ingress.js';
import { workerHttpRequest } from '../shared/worker-utils.js';
import { stripMemoryTags } from '../utils/tag-stripping.js';
import { redactSensitive } from '../utils/redaction.js';
import { readContainedFile } from '../services/media/files.js';
import { resolveRuntimeContext, type RuntimeContext } from '../services/hooks/runtime-selector.js';
import { LOCAL_MAX_SOURCE_BYTES as LIBRARY_SOURCE_MAX_BYTES } from '../services/media/converter.js';
import { isServerClientError } from '../services/hooks/server-client.js';
import { libraryWorkerTransport, retainServerLibraryOutputs, serverScope, spoolWorkerLibraryOutputs } from './spool-hook-event.js';
import type { NormalizedHookInput } from './types.js';
import { acknowledgedNativeServerGrant, inspectionBinding, libraryReceiverScope } from './library-request.js';

export interface LibraryCandidate {
  path: string;
  title?: string;
  occurredAtEpoch: number;
  toolUseId: string | null;
  signal: NonNullable<LibraryOutput['signal']>;
  inline?: ReturnedImage;
  sourceBeforeEpoch?: number;
}

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const safeId = (id: string | undefined) => !!id && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id);
const CHUNK_SIZE = 50;
const LIVE_CAPTURE_BUDGET_MS = 12_000;

// Publish the complete producer identity once, including when concurrent hooks
// run before a worker has configured a sync device ID.
function producerId(configured: string): string {
  const dir = resolveDataDir();
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'library-producer-id');
  try { return readFileSync(path, 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const id = safeId(configured) ? configured : randomUUID();
  const temporary = join(dir, '.library-producer-' + randomUUID());
  writeFileSync(temporary, id, { flag: 'wx', mode: 0o600 });
  try { linkSync(temporary, path); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally { unlinkSync(temporary); }
  return readFileSync(path, 'utf8');
}

export function libraryAssetType(path: string): LibraryOutput['assetType'] {
  const ext = extname(path).toLowerCase().slice(1);
  if (ext === 'pdf') return 'pdf';
  if (/^(png|jpe?g|webp|tiff?|gif|bmp|heic|svg)$/.test(ext)) return 'image';
  if (/^(mp4|m4v|webm|mov|mkv|avi|mpeg)$/.test(ext)) return 'video';
  if (/^(m4a|aac|mp3|flac|wav|ogg|aiff)$/.test(ext)) return 'audio';
  if (/^(docx?|odt|rtf)$/.test(ext)) return 'document';
  if (/^(pptx?|odp|key)$/.test(ext)) return 'slides';
  if (/^(xls[xmb]?|csv|tsv|ods|numbers)$/.test(ext)) return 'spreadsheet';
  if (/^(html?|xhtml)$/.test(ext)) return 'web';
  if (/^(md|markdown|txt|rst)$/.test(ext)) return 'text';
  return 'other';
}

function safeName(raw: string): string {
  return raw.trim() && raw.length <= 240 && !/[\\/:<>\x00-\x1f\x7f]/u.test(raw)
    && stripMemoryTags(raw) === raw.trim() && redactSensitive(raw, {enabled:true,genericEnabled:true}).redacted === raw ? raw : 'File';
}

export function protectedLibraryPath(path: string): boolean {
  const normalized = path.split(sep).join('/');
  return isSensitiveFilePath(normalized)
    || /(?:^|\/)(?:\.git|\.kube|node_modules|secrets?|credentials?)(?:\/|$)/i.test(normalized)
    || /^(?:secrets?|credentials?)[._-]/i.test(basename(path));
}

function readSource(candidate: LibraryCandidate, roots: string[], maxBytes = LIBRARY_SOURCE_MAX_BYTES) {
  if (candidate.inline?.failureCode) throw new MediaError(candidate.inline.failureCode);
  if (candidate.inline) return decodeInlineCandidate(candidate.inline);
  const real = realpathSync(candidate.path);
  if (protectedLibraryPath(candidate.path) || protectedLibraryPath(real)) throw new MediaError('unauthorized_owner');
  const root = roots.find(dir => real.startsWith(dir.endsWith(sep) ? dir : dir + sep));
  if (!root || !statSync(real).isFile()) throw new MediaError('unauthorized_owner');
  // A delayed hook must never read a later version from the same path.
  // ctime also catches a replacement that preserved the modification time.
  const unchanged = () => {
    if (candidate.sourceBeforeEpoch === undefined) return;
    if (resolve(candidate.path) !== real) throw new MediaError('unsupported_source');
    const stat = statSync(real);
    if (Math.max(stat.mtimeMs,stat.ctimeMs) >= candidate.sourceBeforeEpoch) throw new MediaError('checksum_mismatch');
  };
  unchanged();
  const bytes = readContainedFile(root, real, maxBytes);
  unchanged();
  if (realpathSync(candidate.path) !== real) throw new MediaError('unsupported_source');
  return bytes;
}

function sourceFailure(error: unknown): Pick<LibraryOutput, 'availability' | 'failureCode'> {
  const code = (error as {code?:string} | null)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') return { availability:'missing', failureCode:'media_not_found' };
  if (code === 'EACCES' || code === 'EPERM' || code === 'unauthorized_owner') return { availability:'denied',failureCode:'unauthorized_owner' };
  if (code === 'unsupported_format' || code === 'decoder_unavailable') return { availability:'unsupported', failureCode:code };
  return { availability:'failed',failureCode:isMediaErrorCode(code) ? code : 'storage_unavailable' };
}

type ResourceScanner = typeof import('../services/media/library-page.js').libraryResourceNames;
function versionWithResources(contentHash: string, resources?: ReadonlyMap<string, Uint8Array>): string {
  if (!resources?.size) return contentHash;
  const members = [...resources.keys()].sort().map(name => [name, hash(Buffer.from(resources.get(name)!))]);
  return hash(JSON.stringify([contentHash, members]));
}

function receiptKey(input: NormalizedHookInput, candidate: LibraryCandidate, sourceEventId: string, outputSlot: string) {
  return JSON.stringify([safeId(input.agentId) ? input.agentId : null, sourceEventId, outputSlot,
    candidate.toolUseId ?? input.turnId ?? candidate.occurredAtEpoch]);
}

function registration(input: NormalizedHookInput, candidate: LibraryCandidate, roots: string[], local: boolean, candidates: Map<string, LibraryCandidate>, scan?: ResourceScanner): LibraryOutput {
  const publication = candidate.signal === 'publish';
  const filename = candidate.inline ? candidate.title! : basename(candidate.path);
  const name = safeName(publication || local ? candidate.title ?? filename : filename);
  const outputSlot = hash(candidate.path);
  const requestKey = input.requestNativeId ?? input.requestStartedAtEpoch;
  const eventId = (anchor: string) => hash(JSON.stringify([input.sessionId, input.agentId ?? null, anchor, ...(requestKey ? [requestKey] : [])]));
  const call = candidate.signal === 'declaration' ? candidate.toolUseId || input.turnId : candidate.toolUseId ?? input.turnId;
  let sourceEventId = eventId(call ?? outputSlot);
  if (candidate.signal === 'declaration') {
    const previous = eventId(outputSlot);
    // A bound request already distinguishes turns. Only claim a legacy slot
    // when this unbound call would actually have a different identity.
    if (requestKey || (sourceEventId !== previous && !claimDeclarationCallIdentity(
      normalizePlatformSource(input.platform), input.sessionId, receiptKey(input,candidate,previous,outputSlot),
    ))) sourceEventId = previous;
  }
  const occurredAtEpoch = candidate.occurredAtEpoch > 0 ? candidate.occurredAtEpoch : Date.now();
  const file: LibraryOutput = {
    name, sourceEventId, outputSlot, version:hash(JSON.stringify([sourceEventId, candidate.toolUseId])), occurredAtEpoch,
    assetType:publication ? 'web' : libraryAssetType(filename), signal:candidate.signal, declared:candidate.signal === 'declaration',
    availability:'origin-only',
  };
  if (publication) {
    if (local) file.publishedUrl = candidate.path;
    return file;
  }
  try {
    const bytes = readSource(candidate, roots);
    file.contentHash = hash(bytes);
    file.version = file.contentHash;
    if (local && !candidate.inline) file.sourcePath = candidate.path;
    if (/\.(?:html?|md|markdown)$/i.test(candidate.path)) {
      if (!scan) throw new MediaError('decoder_unavailable');
      file.version = versionWithResources(file.contentHash, pageResources(candidate, bytes, candidates, roots, scan));
    }
  } catch (error) { Object.assign(file, sourceFailure(error)); }
  return file;
}

export function pathlessLibraryOutputs(payload: LibraryOutputsPayload): LibraryOutputsPayload {
  return { ...payload, files:payload.files.map(({ sourcePath, publishedUrl, ...file }) => file) };
}

type Register = (files: LibraryOutput[]) => Promise<void>;
function permissions(remote: boolean) {
  // Media consent can change between conversion and the paid network write.
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, {readOnly:true});
  return settings.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED === 'true' && (!remote || settings.CLAUDE_MEM_LIBRARY_REMOTE_UPLOAD_ENABLED === 'true');
}

async function attach(runtime: RuntimeContext, destination: ReturnType<typeof libraryWorkerTransport> | undefined, remote: boolean, payload: LibraryOutputsPayload, bytes: Buffer, deadline: number) {
  const file = payload.files[0];
  if (!file.representation || !permissions(remote)) return false;
  const options = {timeoutMs: Math.max(1, Math.min(3000, deadline - Date.now()))};
  const token = destination?.token;
  const headers: Record<string,string> = remote && token ? {Authorization: 'Bearer ' + token} : {};
  let preflight;
  if (runtime.runtime === 'server') {
    preflight = await runtime.client.prepareLibraryOutput(runtime.projectId, payload, options);
  } else {
    if (remote && !token) return false;
    const response = await workerHttpRequest('/api/library-media/prepare', {method:'POST', redirect:'error', expectedBaseUrl:destination?.baseUrl, ...options,
      headers:{...headers,'Content-Type':'application/json'}, body:JSON.stringify({payload})});
    if (!response.ok) return false;
    preflight = await response.json() as {registered?:boolean; upload?:boolean; maxBytes?:number; available?:boolean};
  }
  if (preflight.registered !== true) return false;
  if (preflight.upload !== true) return preflight.available === true;
  if (!Number.isSafeInteger(preflight.maxBytes) || preflight.maxBytes! < bytes.length || Date.now() >= deadline || !permissions(remote)) return false;
  if (runtime.runtime === 'server') {
    await runtime.client.uploadLibraryOutput(runtime.projectId, payload, bytes, options);
    return true;
  }
  const response = await workerHttpRequest('/api/library-media/content/' + file.representation.sha256, {
    method:'PUT', redirect:'error', expectedBaseUrl:destination?.baseUrl, ...options, headers:{...headers,'Content-Type':'application/octet-stream',
      'Content-Length':String(bytes.length),'x-library-registration':Buffer.from(JSON.stringify(payload)).toString('base64url')},
    body:new Uint8Array(bytes),
  });
  return response.status === 204;
}

function pageResources(candidate: LibraryCandidate, bytes: Buffer, candidates: Map<string,LibraryCandidate>, roots: string[],
  libraryResourceNames: typeof import('../services/media/library-page.js').libraryResourceNames) {
  const resources = new Map<string, Uint8Array>();
  const base = dirname(candidate.path);
  let remaining = LIBRARY_SOURCE_MAX_BYTES - bytes.length;
  function collect(parent: string, content: Buffer) {
    for (const name of libraryResourceNames(content, parent)) {
      const target = resolve(base, name);
      const key = relative(base, target).split(sep).join('/');
      if (resources.has(key)) continue;
      const resource = candidates.get(target);
      if (resources.size >= 64 || !resource || key.startsWith('../')) throw new MediaError('unsupported_source');
      const resourceBytes = readSource(resource, roots, remaining);
      resources.set(key, resourceBytes);
      remaining -= resourceBytes.length;
      collect(key, resourceBytes);
    }
  }
  collect(basename(candidate.path), bytes);
  return resources;
}

/** Only registration metadata is durable. Conversion consumes the exact verified bytes at this origin. */
export async function registerLibraryCandidates(input: NormalizedHookInput, candidates: Map<string,LibraryCandidate>, roots: string[], budgetMs = LIVE_CAPTURE_BUDGET_MS) {
  const settings = loadFromFileOnce();
  const runtime = resolveRuntimeContext();
  const destination = runtime.runtime === 'server' ? undefined : libraryWorkerTransport(settings);
  const remote = !destination || destination.remote;
  if (input.nativeStopReceipt && input.nativeStopReceipt.receiver !== libraryReceiverScope()) return;
  const grant = runtime.runtime === 'server' && input.requestNativeId
    ? acknowledgedNativeServerGrant(input,input.requestNativeId) : input.serverLibraryGrant;
  if (grant && (runtime.runtime !== 'server' || (grant.receiver !== 'server:'+serverScope(runtime) &&
      grant.receiver !== 'native-server:'+runtime.client.libraryRegistrationScope(runtime.projectId,'native')) ||
      (input.requestStartedAtEpoch !== undefined && grant.at !== input.requestStartedAtEpoch))) return;
  if (runtime.runtime === 'server' && input.requestNativeId && !grant) return;
  const requestStartedAtEpoch = grant?.at ?? input.requestStartedAtEpoch;
  const workerBinding = destination?.inspectionAllowed && requestStartedAtEpoch
    ? (input.nativeStopReceipt?.inspectionBinding ?? inspectionBinding(input,requestStartedAtEpoch)) : undefined;
  const base = {contentSessionId:input.sessionId, platformSource:normalizePlatformSource(input.platform),
    ...(grant && {serverRequestProof:grant.proof}),
    ...(runtime.runtime!=='server' && input.requestNativeId ? {requestNativeId:input.requestNativeId} : {}),
    ...(requestStartedAtEpoch ? {requestStartedAtEpoch,...(!remote && workerBinding && {inspectionBinding:workerBinding})} : {}),
    originDeviceId: producerId(settings.CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID), ...(safeId(input.agentId) ? {agentId:input.agentId} : {})};
  // Durable metadata can arrive before the live attachment. Only the live
  // prepare/content exchange carries the remote submit's inspection proof.
  const liveBinding = destination?.remote && destination.token && permissions(true) ? workerBinding : undefined;
  let serverUnavailable = false;
  const deadline = Date.now() + budgetMs;
  const save: Register = async files => {
    if (!files.length) return;
    const payload = {...base, files};
    if (runtime.runtime === 'server') {
      const safe = pathlessLibraryOutputs(payload);
      if (!serverUnavailable) {
        try { await runtime.client.registerLibraryOutputs(runtime.projectId,safe); return; }
        catch (error) {
          // An explicit grant rejection cannot authorize a different receiver.
          if (!isServerClientError(error) || (!error.isFallbackEligible() && error.kind !== 'invalid_response')) throw error;
          serverUnavailable = true;
        }
      }
      retainServerLibraryOutputs(runtime,safe);
    } else {
      spoolWorkerLibraryOutputs(remote ? pathlessLibraryOutputs(payload) : payload, remote);
      // The live notification may record an inconclusive inspection for a failed
      // completed handoff. Durable metadata redelivery never calls this endpoint.
      for (const file of files) {
        if ((!base.requestNativeId && !base.requestStartedAtEpoch) || !file.failureCode ||
            !['attachment','declaration','publish'].includes(file.signal ?? '') || Date.now()>=deadline) continue;
        const token=destination?.token;
        if (remote && !token) continue;
        const safe=pathlessLibraryOutputs({...base,...(liveBinding && {inspectionBinding:liveBinding}),files:[file]});
        try {
          await workerHttpRequest('/api/library-media/prepare',{method:'POST',redirect:'error',expectedBaseUrl:destination?.baseUrl,
            timeoutMs:Math.min(250,Math.max(1,deadline-Date.now())),headers:{'Content-Type':'application/json',
              ...(remote && token ? {Authorization:'Bearer '+token} : {})},body:JSON.stringify({payload:safe})});
        } catch { /* The metadata remains available through its ordinary registration. */ }
      }
    }
  };
  const entries = [...candidates.values()].filter(c => stripMemoryTags(c.path) === c.path.trim());
  let scanner: ResourceScanner | undefined;
  if (entries.some(candidate => /\.(?:html?|md|markdown)$/i.test(candidate.path))) {
    try { scanner = (await import('../services/media/library-producer.js')).libraryResourceNames; } catch { /* unavailable reader leaves the row visible */ }
  }
  const pending: Array<{candidate:LibraryCandidate;file:LibraryOutput}> = [];
  for (let i = 0; i < entries.length; i += CHUNK_SIZE) {
    const files = entries.slice(i,i+CHUNK_SIZE).flatMap(candidate => {
      const file = registration(input,candidate,roots,!remote,candidates,scanner);
      const event = receiptKey(input,candidate,file.sourceEventId,file.outputSlot);
      if (!acceptsLibraryEventVersion(base.platformSource, input.sessionId, event, file.version)) return [];
      if (!file.failureCode && file.contentHash && settings.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED === 'true') pending.push({candidate,file});
      return [file];
    });
    await save(files);
  }
  if (!pending.length) return;
  let producer;
  try { producer = await import('../services/media/library-producer.js'); }
  catch {
    for (let i = 0; i < pending.length; i += CHUNK_SIZE) {
      await save(pending.slice(i, i + CHUNK_SIZE).map(({file}) => ({...file, availability:'unsupported', failureCode:'decoder_unavailable'})));
    }
    return;
  }
  const { convertLibraryOutput, libraryResourceNames } = producer;
  const updates: LibraryOutput[] = [];
  for (const {candidate,file} of pending) {
    if (Date.now() >= deadline) {
      updates.push({...file,availability:'unresolved',failureCode:'conversion_timeout'});
      continue;
    }
    try {
      const bytes = readSource(candidate,roots);
      if (hash(bytes) !== file.contentHash) throw new MediaError('checksum_mismatch');
      const name = candidate.inline ? candidate.title! : basename(candidate.path);
      const resources = ['web','text'].includes(file.assetType) ? pageResources(candidate, bytes, candidates, roots, libraryResourceNames) : undefined;
      if (versionWithResources(file.contentHash!, resources) !== file.version) throw new MediaError('checksum_mismatch');
      const converted = await convertLibraryOutput(bytes, name, {resources, deadlineMs:deadline});
      // A receiver without the producer's export grant receives metadata only.
      if (remote && !permissions(true)) continue;
      if (serverUnavailable) {
        updates.push({...file,availability:'unresolved',failureCode:'storage_unavailable'});
        continue;
      }
      const manifest = {sha256:converted.sha256,mimeType:converted.mimeType,recipe:converted.recipe,
        extension:converted.extension,bytes:converted.bytes.length};
      const payload = pathlessLibraryOutputs({...base,...(liveBinding && {inspectionBinding:liveBinding}), files:[{...file,representation:manifest}]});
      if (!await attach(runtime,destination,remote,payload,converted.bytes,deadline)) {
        updates.push({...file,availability:'unresolved',failureCode:'storage_unavailable'});
      }
    } catch (error) { updates.push({...file,...sourceFailure(error)}); }
  }
  for (let i = 0; i < updates.length; i += CHUNK_SIZE) await save(updates.slice(i,i+CHUNK_SIZE));
}
