import { containsPrivateMarker } from './inspection-privacy.js';
import { CRITERION_RESULTS, REQUEST_BINDING_REASONS } from '../../shared/delivery-inspection.js';
import { z } from 'zod';
import {
  LIBRARY_CAPTURE_SIGNALS, FEED_ASSET_AVAILABILITY, FEED_ASSET_TYPES, FEED_ROW_EVIDENCE_KINDS,
  type FeedAsset, type FeedDefinition, type FeedEntry, type FeedEvidenceRef, type FeedScopes, type FeedSeen,
  type WorkFeedKind,
} from '../../shared/work-feed.js';
import { redactSensitive } from '../../utils/redaction.js';
import {
  workFeedAssetId, workFeedEntryId, workFeedIdBelongsTo, workFeedSeenKey,
} from './shared-records.mjs';
import { canonicalJson } from '../sync/CanonicalContent.js';

// Source URLs, paths and tool payloads belong at the origin. Only an opaque
// locator or bounded display wording gets into an authored shared record.
export const safeDisclosure = (text: string) =>
  !/(?:[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\\]|[a-z][a-z0-9+.-]*:\/\/|(?:^|[\s('"=\x60])(?:~?\/|\.{1,2}\/|[a-z]:\/|\$\{?(?:HOME|USERPROFILE)\}?\/)|(?:token|secret|password|api[_-]?key|signature)\s*=\s*\S)/iu.test(text)
  && redactSensitive(text, { enabled: true, genericEnabled: true }).redacted === text;
const wording = (max: number) => z.string().min(1).max(max).refine(s => s.trim().length > 0 && safeDisclosure(s));
export const isFeedWording = (value: unknown, max: number): value is string => wording(max).safeParse(value).success;
const opaque = z.string().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/).refine(safeDisclosure);
const identity = opaque.refine(id => !/^(?:unknown|unattributed|you)$/i.test(id));
const project = z.string().min(1).max(200).regex(/^[\w.-]+(?:\/[\w.-]+)?$/)
  .refine(s => s.split('/').every(part => part !== '.' && part !== '..') && safeDisclosure(s));
export const isFeedProjectId = (value: string) => project.safeParse(value).success;
export const isFeedAgentId = (value: string) => identity.safeParse(value).success;
export const isFeedAssetTitle = (value: string) => wording(240).safeParse(value).success;
export const WORK_FEED_MAX_EVIDENCE = 48;
const revision = z.string().min(1).max(20).regex(/^[1-9][0-9]*$/)
  .refine(s => s.length < 20 || s <= '18446744073709551615');
const time = z.number().int().nonnegative().max(8_640_000_000_000_000);
const entryId = z.string().regex(/^entry_[a-f0-9]{64}$/);
const assetId = z.string().regex(/^asset_[a-f0-9]{64}$/);
const definitionId = z.string().regex(/^definition_[a-f0-9]{64}$/);
const groupId = z.string().regex(/^g_[a-f0-9]{12}$/);
const conversation = z.string().max(440).refine(s => {
  try {
    const parts = JSON.parse(s);
    return Array.isArray(parts) && parts.length === 3 && parts[0] === 'conversation'
      && opaque.safeParse(parts[1]).success && opaque.safeParse(parts[2]).success && JSON.stringify(parts) === s;
  } catch { return false; }
});
const identifiers = (schema: z.ZodType<string>) => z.array(schema).max(64).refine(items => new Set(items).size === items.length);
const scopes = z.strictObject({
  projectIds: identifiers(project), agentIds: identifiers(identity), personIds: identifiers(identity),
  focusIds: identifiers(opaque), instructionIds: identifiers(definitionId),
}) satisfies z.ZodType<FeedScopes>;
const rowRef = z.strictObject({ kind: z.enum(FEED_ROW_EVIDENCE_KINDS), device: opaque, row: revision });
const sessionRef = z.strictObject({ kind: z.literal('session'), conversation });
const valueHash = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const groupRef = z.strictObject({ kind: z.literal('group'), key: groupId, revision, valueHash:valueHash.optional() });
const progressFields = { kind: z.literal('progress'), key: groupId, revision };
const evidence = z.union([
  rowRef, sessionRef, groupRef, z.strictObject({...progressFields,valueHash:valueHash.optional()}),
  z.strictObject({ ...progressFields, facet: z.literal('milestone'), index: z.number().int().min(0).max(99) }),
  z.strictObject({ ...progressFields, facet: z.literal('outcome') }),
  z.strictObject({ kind: z.literal('rule'), key: z.string().regex(/^(?:own|pref)_[a-f0-9]{12}$/), revision, device: opaque, row: revision }),
  z.strictObject({ kind: z.literal('asset'), key: assetId }),
]) satisfies z.ZodType<FeedEvidenceRef>;
export const isFeedEvidenceRef = (value: unknown): value is FeedEvidenceRef => evidence.safeParse(value).success;
const refs = (min = 0) => z.array(evidence).min(min).max(WORK_FEED_MAX_EVIDENCE)
  .refine(items => new Set(items.map(canonicalJson)).size === items.length);
const entry = z.strictObject({
  id: entryId, originDeviceId: opaque, cause: opaque, purpose: z.literal('general').or(definitionId),
  createdAt: time, authorId: identity.optional(), headline: wording(200), body: wording(2400),
  request: z.union([rowRef.refine(r => r.kind === 'prompt' || r.kind === 'summary' || r.kind === 'work-state'), sessionRef, groupRef]),
  evidence: refs(1), assetIds: identifiers(assetId), scopes,
  ownerDirections:z.array(z.strictObject({source:z.strictObject({kind:z.literal('prompt'),device:opaque,row:revision}),revision})).max(12).optional(),
  deliveryFacts: z.array(z.strictObject({assetId, digest:z.string().regex(/^[a-f0-9]{64}$/)})).min(1).max(12).optional(),
  definitionGrants: z.array(z.strictObject({id:definitionId,revision,valueHash:z.string().regex(/^[A-Za-z0-9_-]{43}$/)}))
    .max(16).refine(grants => new Set(grants.map(g => g.id)).size === grants.length).optional(),
  ownerAction: z.strictObject({ approvalBy:identity.optional(), text: wording(480), evidence: refs(1) }).optional(), continuation: evidence.optional(),
}).refine(v => !v.ownerDirections || v.ownerDirections.every(({source}) => source.device===v.originDeviceId
  && v.evidence.some(e => e.kind==='prompt' && e.device===source.device && e.row===source.row)))
  .refine(v => !v.deliveryFacts || v.deliveryFacts.every(f => v.assetIds.includes(f.assetId)))
  .refine(v => v.purpose === 'general' || v.scopes.instructionIds.includes(v.purpose)) satisfies z.ZodType<FeedEntry>;
const asset = z.strictObject({
  id: assetId, originDeviceId: opaque, producerId: opaque.optional(), captureSignal: z.enum(LIBRARY_CAPTURE_SIGNALS).optional(), sourceEventId: opaque, outputSlot: opaque, version: opaque,
  title: wording(240), assetType: z.enum(FEED_ASSET_TYPES), eventAt: time, provenance: refs(), scopes,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  requestBinding: z.strictObject({requestRevision:revision,requestHash:z.string().regex(/^[a-f0-9]{64}$/)}).optional(),
  requestBindingReason: z.enum(REQUEST_BINDING_REASONS).optional(),
  representation: z.strictObject({ id: opaque, recipe: opaque }).optional(),
  inspection:z.strictObject({
    request:z.strictObject({kind:z.literal('prompt'),device:opaque,row:revision}),
    requestRevision:revision,requestHash:z.string().regex(/^[a-f0-9]{64}$/),assetVersion:opaque,
    inspectedHash:z.string().regex(/^[a-f0-9]{64}$/).optional(),deliveredToLibrary:z.boolean(),
    findings:z.array(z.strictObject({criterion:wording(240),result:z.enum(CRITERION_RESULTS),evidence:wording(320)})).min(1).max(16),
  }).optional(),
  availability: z.enum(FEED_ASSET_AVAILABILITY), failureReason: wording(320).optional(), inspectionRefs: refs(),
}).refine(v => {
  const i = v.inspection;
  if (v.requestBinding && (!v.producerId || v.provenance[0]?.kind !== 'prompt' ||
      v.provenance[0].device !== v.originDeviceId || v.requestBindingReason ||
      (i && (i.requestRevision !== v.requestBinding.requestRevision || i.requestHash !== v.requestBinding.requestHash ||
        canonicalJson(i.request) !== canonicalJson(v.provenance[0]))))) return false;
  if (i && (v.requestBindingReason || containsPrivateMarker(i.findings.flatMap(f=>[f.criterion,f.evidence])) || i.assetVersion!==v.version || i.request.device!==v.originDeviceId ||
      !v.provenance.some(ref=>canonicalJson(ref)===canonicalJson(i.request)) ||
      (i.inspectedHash && i.inspectedHash!==v.representation?.id) ||
      (!i.inspectedHash && (i.deliveredToLibrary || i.findings.some(f=>f.result==='met'))))) return false;
  if (v.availability === 'available' || v.availability === 'origin-only') return v.failureReason === undefined;
  return v.representation === undefined && (v.availability !== 'failed' || v.failureReason !== undefined);
}) satisfies z.ZodType<FeedAsset>;
const definition = z.strictObject({ id: definitionId, ownerId: identity, instruction: wording(2400), scopes }) satisfies z.ZodType<FeedDefinition>;
export const feedInstructionFields = definition.pick({instruction:true,scopes:true}).extend({
  instruction:definition.shape.instruction.refine(s => !containsPrivateMarker([s])),
});
const seen = z.strictObject({ readerId: identity, entryId, seenRevision: revision }) satisfies z.ZodType<FeedSeen>;

export function isWorkFeedValue(kind: WorkFeedKind, key: string, value: unknown, deleted: boolean, writer?: string): boolean {
  if (deleted && value !== null) return false;
  switch (kind) {
    case 'feed-entry': {
      if (!entryId.safeParse(key).success || (writer !== undefined && !workFeedIdBelongsTo('entry', key, writer))) return false;
      if (deleted) return true;
      const v = entry.safeParse(value);
      return v.success && v.data.id === key && (writer === undefined || v.data.originDeviceId === writer)
        && workFeedEntryId(v.data.originDeviceId, v.data.cause, v.data.purpose) === key;
    }
    case 'feed-asset': {
      if (!assetId.safeParse(key).success || (writer !== undefined && !workFeedIdBelongsTo('asset', key, writer))) return false;
      if (deleted) return true;
      const v = asset.safeParse(value);
      return v.success && v.data.id === key && (writer === undefined || v.data.originDeviceId === writer)
        && workFeedAssetId(v.data.originDeviceId, v.data.sourceEventId, v.data.outputSlot, v.data.version) === key;
    }
    case 'feed-definition': {
      if (!definitionId.safeParse(key).success) return false;
      if (deleted) return true;
      const v = definition.safeParse(value);
      return v.success && v.data.id === key && workFeedIdBelongsTo('definition', key, v.data.ownerId);
    }
    case 'feed-seen': {
      if (deleted) return false;
      const v = seen.safeParse(value);
      return v.success && key === workFeedSeenKey(v.data.readerId, v.data.entryId);
    }
  }
}
