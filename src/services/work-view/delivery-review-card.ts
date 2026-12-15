import type { Database } from 'bun:sqlite';
import type { FeedAsset } from '../../shared/work-feed.js';
import type { ReviewStackCard } from '../../shared/review-stack.js';
import { cardId, focusIdFor } from './review-stack-schema.js';
import { renderReviewStack, type ReviewStackRecord } from './review-stack.js';
export function deliveryReviewCard(asset:FeedAsset):ReviewStackCard {
  const fact=asset.inspection;
  const key='auto-file:'+asset.id+(fact ? ':'+fact.requestRevision+':'+fact.requestHash : '');
  const focus=asset.scopes.projectIds[0] ?? 'My Work';
  return {id:cardId(key),key,title:asset.title,focus,focusId:focusIdFor(focus),what:'A verified viewing copy is ready for review.',
    context:'Captured during this request.',createdAt:asset.eventAt,...(fact && {canApprove:true,findings:fact.findings})};
}

/** Read just this immutable card’s validated event heads. A group decision contributes
 * only if its saved membership mentions this card. Read its complete bounded parts so
 * a withdrawn part cannot silently admit a group or an approval descended from it. */
export function deliveryReviewer(db:Database,asset:FeedAsset):string|undefined {
  const card=deliveryReviewCard(asset);
  if (db.query("SELECT 1 FROM work_feed_heads WHERE kind='stack-card' AND key=?").get(card.id)) return;
  const rows=db.query<{kind:string;key:string;fields:string},[string,string]>(`
    WITH groups(id) AS MATERIALIZED (
      SELECT DISTINCT substr(key,1,36) FROM work_feed_review_cards WHERE target=? AND kind='stack-group-part'
    ), related(kind,key) AS (
      SELECT kind,key FROM work_feed_review_cards WHERE target=? AND kind='stack-event'
      UNION SELECT 'stack-event',id FROM groups
      UNION SELECT r.kind,r.key FROM groups g JOIN work_feed_review_cards r ON r.target=g.id AND r.kind='stack-event'
      UNION SELECT h.kind,h.key FROM groups g JOIN work_feed_heads h ON h.kind='stack-group-part'
        AND h.key>=g.id||':' AND h.key<g.id||';'
    )
    SELECT h.kind,h.key,e.fields FROM related r JOIN work_feed_heads h ON h.kind=r.kind AND h.key=r.key
      JOIN work_state_entries e ON e.id=h.source_id WHERE h.deleted=0`).all(card.id,card.id);
  const records:ReviewStackRecord[]=rows.map(row=>{
    const {payload,revision,hash}=JSON.parse(row.fields);
    return {kind:row.kind,key:row.key,value:JSON.parse(payload),hash,revision,deleted:false};
  });
  return renderReviewStack(records,{automaticCards:[card]}).reviews.find(r=>r.cardId===card.id && r.action==='approve')?.reviewerId;
}
