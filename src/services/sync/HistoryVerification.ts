import type { ContentKind } from './CanonicalContent.js';

export const HISTORY_CHECK_PAGE = 200;
const DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const HASH = /^[A-Za-z0-9_-]{43}$/;
const decimal = (x: unknown): x is string => typeof x === 'string' && DECIMAL.test(x) && BigInt(x) <= 18446744073709551615n;
const hash = (x: unknown): x is string => typeof x === 'string' && HASH.test(x);

export interface HistoryIdentity {
  id: string;
  kind: ContentKind;
  origin_local_id: string;
  created_at_epoch: string;
  revision: string;
  payloadHash: string;
  operationHash: string;
}

export const HISTORY_CLOUD_STATES = ['verified','missing','possible_alias','tombstoned','legacy_projection','remote_newer','conflict','projection_incomplete'] as const;
export type HistoryCloudState = typeof HISTORY_CLOUD_STATES[number];

function object(x: unknown): Record<string,unknown> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Error('Malformed history response');
  return x as Record<string,unknown>;
}

/** Require a complete, same-epoch identity set. Neither a partial response nor
 * absence of a projection while a head exists can prove missing history. */
export function classifyHistoryPage(items: HistoryIdentity[], raw: unknown, epoch: string, device: string): {
  headSeq: string; states: Map<string, HistoryCloudState>;
} {
  const response=object(raw);
  if (response.epoch!==epoch || !decimal(response.head_seq) || !Array.isArray(response.items)
      || response.items.length!==items.length) throw new Error('Incomplete or stale history proof');
  const headSeq=response.head_seq;
  const requested=new Map(items.map(i=>[i.id,i]));
  if (requested.size!==items.length) throw new Error('Duplicate requested identity');
  const states=new Map<string,HistoryCloudState>();
  for (const value of response.items) {
    const row=object(value);
    if (typeof row.id!=='string' || !requested.has(row.id) || states.has(row.id)
        || typeof row.possible_alias!=='boolean') throw new Error('History response identity mismatch');
    const local=requested.get(row.id)!;
    const c=row.content===null?null:object(row.content);
    const h=row.head===null?null:object(row.head);
    if (h && (!decimal(h.entity_rev) || !decimal(h.seq) || h.seq==='0' || BigInt(h.seq)>BigInt(headSeq)
        || !hash(h.operation_sha256))) throw new Error('Malformed authoritative head');
    if (c && (c.kind!==local.kind || c.origin_local_id!==local.origin_local_id || c.origin_device_id!==device
        || !decimal(c.entity_rev) || !decimal(c.hub_epoch) || !decimal(c.hub_seq)
        || typeof c.deleted!=='boolean' || !hash(c.payload_sha256))) throw new Error('Malformed content projection');
    let state:HistoryCloudState;
    if (c?.deleted) state='tombstoned';
    else if (!c && !h) state=row.possible_alias?'possible_alias':'missing';
    else if (!c) state='projection_incomplete';
    else if (c.hub_seq==='0') state='legacy_projection';
    else if (!h || c.hub_epoch!==epoch || !decimal(c.hub_seq) || BigInt(c.hub_seq)>BigInt(headSeq)) state='projection_incomplete';
    else if (BigInt(String(c.entity_rev))>BigInt(local.revision)) state='remote_newer';
    else if (c.entity_rev===local.revision && c.payload_sha256===local.payloadHash
        && h.entity_rev===local.revision && h.operation_sha256===local.operationHash && c.hub_seq===h.seq) state='verified';
    else state='conflict';
    states.set(local.id,state);
  }
  return {headSeq,states};
}
