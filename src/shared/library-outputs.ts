import { z } from 'zod';
import { LIBRARY_CAPTURE_SIGNALS, FEED_ASSET_AVAILABILITY, FEED_ASSET_TYPES } from './work-feed.js';
import { MEDIA_ERROR_CODES, type MediaErrorCode } from './media-contract.js';
import { LIBRARY_REPRESENTATION_MAX_BYTES, isLibraryRepresentationManifest } from './library-representation.js';

const opaque = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const output = z.strictObject({
  name: z.string().min(1).max(240).regex(/^[^/\\:\x00-\x1f\x7f<>]+$/u),
  assetType: z.enum(FEED_ASSET_TYPES),
  sourceEventId: opaque, outputSlot: opaque, version: opaque,
  occurredAtEpoch: z.number().int().positive().max(8_640_000_000_000_000),
  declared: z.boolean(),
  signal: z.enum(LIBRARY_CAPTURE_SIGNALS).optional(),
  availability: z.enum(FEED_ASSET_AVAILABILITY),
  failureCode: z.enum(MEDIA_ERROR_CODES).optional(),
  contentHash: digest.optional(),
  representation: z.strictObject({
    sha256: digest, bytes: z.number().int().positive().max(LIBRARY_REPRESENTATION_MAX_BYTES),
    mimeType: z.string().max(100).regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/),
    extension: z.string().regex(/^[a-z0-9]{1,12}$/), recipe: opaque,
  }).optional(),
});
const payload = z.strictObject({
  contentSessionId: z.string().min(1).max(512), platformSource: z.string().min(1).max(128),
  requestNativeId: z.string().regex(/^live-claude:[A-Za-z0-9_-]{1,128}$/).optional(),
  inspectionBinding: digest.optional(),
  requestStartedAtEpoch: z.number().int().positive().max(8_640_000_000_000_000).optional(),
  originDeviceId: opaque, agentId: opaque.optional(), files: z.array(output).min(1).max(50),
});
function derived(file: z.infer<typeof output>) {
  return !file.representation || (!!file.contentHash && file.contentHash !== file.representation.sha256 && isLibraryRepresentationManifest(file.representation));
}
export const remoteLibraryOutputs = payload.refine(p => p.files.every(derived));
export const serverRequestProof = digest;
export const serverLibraryRegistration = payload.omit({inspectionBinding:true}).extend({
  serverRequestProof:serverRequestProof.optional(),
}).refine(p => p.files.every(derived));
const localOutput = output.extend({
  sourcePath: z.string().min(1).max(4096).optional(),
  publishedUrl: z.url({ protocol: /^https?$/ }).max(4096).optional(),
});
export const localLibraryOutputs = payload.extend({files: z.array(localOutput).min(1).max(50)}).refine(p => p.files.every(derived));
export type LibraryOutputsPayload = z.infer<typeof localLibraryOutputs> & {serverRequestProof?:string};
export type LibraryOutput = LibraryOutputsPayload['files'][number];

const failureReasons: Record<MediaErrorCode,string> = {
  converter_disabled: 'Media capture is turned off.', decoder_unavailable: 'The required converter is unavailable.',
  conversion_busy: 'The converter was busy.', conversion_timeout: 'Conversion timed out.',
  source_too_large: 'The source exceeds the conversion size limit.', unsupported_format: 'This format has no safe preview.',
  mime_mismatch: 'The file contents do not match the declared format.', invalid_image: 'The source image could not be decoded.',
  animated_image: 'This image requires a multi-frame preview.', pixel_limit: 'The image exceeds the pixel limit.',
  dimension_limit: 'The image exceeds the dimension limit.', canonical_too_large: 'The converted file exceeds the size limit.',
  derivative_too_large: 'The viewing representation exceeds the transfer limit.', unsupported_source: 'This source cannot be converted.',
  invalid_manifest: 'The representation description could not be validated.', manifest_too_large: 'The representation description is too large.',
  invalid_provenance: 'The source could not be verified.', quota_exceeded: 'The storage quota is exhausted.',
  account_frozen: 'Storage is suspended for this account.', unauthorized_owner: 'Access to this source was denied.',
  media_not_found: 'The source file was missing.', media_not_ready: 'The converter could not produce a viewing representation.',
  checksum_mismatch: 'The representation checksum did not match.', storage_unavailable: 'The receiver could not retain the representation.',
  upload_body_too_large: 'The upload exceeds the receiver limit.', unknown_cost: 'The transfer cost could not be established.',
  spend_limit: 'The transfer exceeds the spending limit.', retry_limit: 'The transfer attempt limit was reached.',
};
export const libraryFailureReason = (code: MediaErrorCode): string => failureReasons[code];
