import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { automaticReviewCards, automaticReviewSources, prepareReviewStackWrite, renderReviewStack, type ReviewStackRecord } from '../../../src/services/work-view/review-stack.js';
import type { ReviewStackAction, ReviewStackImportCard } from '../../../src/shared/review-stack.js';
import { sharedValueHash } from '../../../src/services/work-view/shared-records.mjs';

const time = '2026-11-01T14:00:00Z';
const revision = Date.parse(time);
const request = {
  id: 'request-1', projects: ['product'], title: 'Choose the banner', titleSource: 'request-group' as const, updatedAtEpoch: revision,
  progress: { percent: 80, state: 'in-progress' as const, summary: 'Two banner designs are ready.', reviewedThrough: time, checkedAt: time,
    ownerMove: { what: 'Which banner should we use?', since: time } },
};
const fileId = 'local_' + 'a'.repeat(64);
const image = {
  productId: fileId, kind: 'image', title: 'banner.png', atEpoch: revision, available: true,
  deliverable: true, sourceRef: { kind: 'deliverable', id: 23 }, url: '/api/deliverables/23/banner-a0a0a0a0.png',
};
const link = { kind: 'deck', title: 'Designs', url: 'https://design.example.com/designs', atEpoch: revision };
const manual: ReviewStackImportCard = { key: 'manual', focus: 'product', title: 'Review the designs',
  what: 'The design team supplied these three banners for review this week.',
  context: 'The selected banner will appear above the fold on the homepage.', excerpt: 'Choose a banner.' };
const native = automaticReviewCards({ humanRequests: [{ ...request, workProduct: [image, link] }] }, {localFiles: true});

describe('automatic review cards', () => {
  test('derives current actionable decisions and stable identities from recorded requests', () => {
    const [decision] = automaticReviewCards({humanRequests: [request]});
    expect(decision).toMatchObject({category:'decision', requestId:request.id, what:request.progress.ownerMove.what, title:request.title});
    const later = new Date(revision + 90_000).toISOString();
    const next = {...request, progress:{...request.progress, checkedAt:later, reviewedThrough:later}};
    expect(automaticReviewCards({humanRequests:[next]})[0]).toEqual(decision);
    expect(automaticReviewCards({humanRequests:[{...next, progress:{...next.progress, ownerMove:{what:'Which price should we use?', since:later}}}]})[0].id).not.toBe(decision.id);
    for (const update of [
      { updatedAtEpoch:revision + 1 }, { progress:{...request.progress, reviewedThrough:undefined} },
      { lifecycle:{explicit:true, atEpoch:revision + 1, status:'open'} },
      { lifecycle:{explicit:true, atEpoch:revision, status:'shipped'} },
      { progress:{...request.progress, state:'abandoned' as const} },
      { review:{ checked:true, checkedAtEpoch:revision, available:true } },
    ]) expect(automaticReviewCards({humanRequests:[{...request,...update}]})).toEqual([]);
    const [explicit] = automaticReviewCards({humanRequests:[{id:'approval', lifecycle:{explicit:true,status:'awaiting-approval'}}]});
    expect(explicit.category).toBe('decision');
    const approval = { id:'approval', lifecycle:{explicit:true,status:'awaiting-approval'}, workProduct:[link] };
    const key = (update: Partial<typeof request>) => automaticReviewCards({humanRequests:[{...approval,...update}]})[0].id;
    expect(key({updatedAtEpoch:revision+1})).toBe(key({updatedAtEpoch:revision}));
    expect(key({})).not.toBe(automaticReviewCards({humanRequests:[{...approval,workProduct:[link,{...link,url:link.url+'/v2'}]}]})[0].id);
  });

  test('covers all products on a request, preserving published links and origin identity across hosts', () => {
    const products = [image, link, ...[1,2,3,4].map(n => ({...link, url:link.url+n})), {...link, kind:'commit', url:link.url+'/commit'},
      {...link, kind:'branch', url:link.url+'/branch'}, {...link, url:'https://example.com/private/file'}, {...link, url:'https://example.com/report?accessToken=hidden'}];
    expect(automaticReviewCards({humanRequests:[{id:'a',workProduct:products}]})).toHaveLength(6);
    const origin = native.find(c => c.key === 'auto-file:'+fileId)!;
    expect(origin).toMatchObject({localSource:image.url,localPreview:image.url});
    const [remote] = automaticReviewCards({humanRequests:[{id:request.id, workProduct:[{...image, url:undefined, availability:'origin-only', available:false}]}]});
    expect(remote.id).toBe(origin.id);
    expect(remote.localSource).toBeUndefined();
    expect(remote.source).toBeUndefined();
    for (const url of ['/api/deliverables/22/x.png','/api/deliverables/23/%2Fetc%2Fpassword','//private.internal/data','/api/deliverables/23/..']) {
      const [invalid] = automaticReviewCards({humanRequests:[{id:'a',workProduct:[{...image,url}]}]}, {localFiles:true});
      expect(invalid.localSource).toBeUndefined();
    }
    const [hiddenTitle] = automaticReviewCards({humanRequests:[{id:'a', titleSource:'original-human-request',title:'Sensitive opening prompt', projects:['/Users/private'],workProduct:[{...link,title:'https://example.com?token=private'}]}]});
    expect(JSON.stringify(hiddenTitle)).not.toContain('private');
    expect(JSON.stringify(hiddenTitle)).not.toContain('Sensitive opening prompt');
    const [localIdentity] = automaticReviewCards({humanRequests:[{id:'["explicit-request","/Users/private/report"]',workProduct:[link]}]});
    expect(localIdentity.requestId).toBeUndefined();
    expect(JSON.stringify(localIdentity)).not.toContain('/Users');
    expect(automaticReviewCards({humanRequests:[{id:'z',workProduct:[link]},{id:'a',workProduct:[link,link]}]})).toHaveLength(1);
  });

  test('a later request citing a reviewed URL retains the first source, Seen, bookmark and note across reordering', () => {
    const first = { id: 'z-first', workProduct: [link] };
    const later = { id: 'a-later', workProduct: [{ ...link, atEpoch: revision + 1000 }] };
    const undated = { id: '0-undated', workProduct: [{ ...link, atEpoch: undefined }] };
    const options = (requests: Array<{ id: string; workProduct: { kind:string; title:string; url:string; atEpoch?:number }[] }>) => {
      const snapshot = {humanRequests: requests};
      return {automaticCards: automaticReviewCards(snapshot), automaticSources: automaticReviewSources(snapshot)};
    };
    const original = options([first]);
    const cardId = original.automaticCards[0].id;
    const records: ReviewStackRecord[] = [];
    for (const action of [
      {action:'seen',cardId,expectedReviewId:null},
      {action:'bookmark',cardId,saved:true,revision:0},
      {action:'follow-up',cardId,body:'Keep this for launch.'},
    ] satisfies ReviewStackAction[]) {
      const {updates} = prepareReviewStackWrite(records,'action',action,randomUUID(),revision,original);
      for (const {kind,key,value} of updates) records.push({kind,key,value,hash:sharedValueHash(kind,key,value),revision:'1',deleted:false});
    }
    for (const requests of [[later,first,undated],[undated,first,later]]) {
      const view = renderReviewStack(records,options(requests));
      expect(view.cards).toHaveLength(1);
      expect(view.cards[0]).toMatchObject({id:cardId,requestId:first.id,source:link.url});
      expect(view.cards[0].historical).toBeUndefined();
      expect(view.reviews[0]).toMatchObject({cardId,action:'seen'});
      expect(view.bookmarks[0]).toMatchObject({cardId,saved:true});
      expect(view.followUps[0]).toMatchObject({cardId,body:'Keep this for launch.'});
    }
    const reassigned = renderReviewStack(records,options([later]));
    expect(reassigned.cards[0].id).not.toBe(cardId);
    expect(reassigned.followUps).toEqual([]);
    // With equal or absent timestamps the same request wins in either input order.
    for (const atEpoch of [revision, undefined]) {
      const a = {id:'a',workProduct:[{...link,atEpoch}]};
      const b = {id:'b',workProduct:[{...link,atEpoch}]};
      expect(options([a,b]).automaticCards).toEqual(options([b,a]).automaticCards);
    }
  });

  test('uses the same projected identities for reads, actions, group undo and manually imported cards', () => {
    const records: ReviewStackRecord[] = [];
    const commit = (operation: 'action'|'import', input: unknown, cards = native) => {
      const mutation = randomUUID();
      const write = prepareReviewStackWrite(records,operation,input,mutation,revision,{automaticCards:cards});
      for (const {kind,key,value} of write.updates) records.push({kind,key,value,hash:sharedValueHash(kind,key,value),revision:'1',deleted:false});
      return mutation;
    };
    commit('import',{cards:[manual,{...manual,key:'auto-file:'+fileId}]});
    const read = (cards = native) => renderReviewStack(records,{automaticCards:cards});
    const autoFile = read().cards.find(card => card.key === 'auto-file:'+fileId)!;
    expect(autoFile).toMatchObject({title:manual.title,excerpt:manual.excerpt,localSource:image.url, requestId:request.id});
    expect(read().cards).toHaveLength(4);
    const decision = native.find(c => c.category === 'decision')!;
    const fileHead = records.find(row => row.kind === 'stack-card' && row.key === autoFile.id)!;
    const erased: ReviewStackRecord = {...fileHead, revision:'2', deleted:true, value:null};
    expect(renderReviewStack([...records, erased], {automaticCards:native}).cards.some(c => c.id === autoFile.id)).toBe(false);
    const swipe = commit('action',{action:'seen',cardId:decision.id,expectedReviewId:null});
    expect(read().reviews.find(r => r.cardId === decision.id)?.id).toBe(swipe);
    expect(read([]).cards.some(c => c.id === decision.id)).toBe(false);
    expect(read().reviews.find(r => r.cardId === decision.id)?.id).toBe(swipe);
    expect(() => commit('action',{action:'seen',cardId:decision.id,expectedReviewId:null})).toThrow();
    for (const action of [{action:'bookmark',cardId:decision.id,saved:true,revision:0},{action:'follow-up',cardId:decision.id,body:'Check the larger size.'}] satisfies ReviewStackAction[]) commit('action',action);
    expect(read().bookmarks[0].saved).toBe(true);
    expect(read().followUps[0].body).toBe('Check the larger size.');
    const group = commit('action',{action:'seen-group',focus:decision.focus,cardId:decision.id});
    expect(read().reviews).toHaveLength(4);
    const moved = automaticReviewCards({ humanRequests: [{ ...request, projects: ['Reassigned work'], workProduct: [image, link] }] });
    expect(read(moved).reviews).toHaveLength(4);
    expect(read([...native].reverse()).revision).toBe(read().revision);
    commit('action',{action:'undo-group',groupId:group});
    expect(read().reviews.map(r=>r.id)).toEqual([swipe]);
  });

  test('retains only deliberate history while its request is visible, without copying old decisions or URLs', () => {
    const records: ReviewStackRecord[] = [];
    const before = {humanRequests:[{...request, workProduct:[link]}]};
    const after = {humanRequests:[{...request, title:'Published launch', progress:{...request.progress,state:'shipped' as const, ownerMove:undefined}}]};
    const open = {automaticCards:automaticReviewCards(before), automaticSources:automaticReviewSources(before)};
    const closed = {automaticCards:automaticReviewCards(after), automaticSources:automaticReviewSources(after)};
    const decision = open.automaticCards.find(card => card.category === 'decision')!;
    const product = open.automaticCards.find(card => card.source === link.url)!;
    const write = (action:ReviewStackAction, options = open) => {
      const mutationId = randomUUID();
      const write = prepareReviewStackWrite(records, 'action', action, mutationId, revision, options);
      for (const {kind,key,value} of write.updates) records.push({kind,key,value,hash:sharedValueHash(kind,key,value),revision:'1',deleted:false});
      return mutationId;
    };
    expect(renderReviewStack(records,closed).cards).toHaveLength(0);
    write({action:'bookmark',cardId:decision.id,revision:0,saved:true});
    const note = write({action:'follow-up',cardId:product.id,body:'Revisit next week.'});
    const groupId = write({action:'seen-group',focus:decision.focus,cardId:decision.id});
    const history = renderReviewStack(records,closed);
    expect(history.cards).toHaveLength(2);
    for (const card of history.cards) expect(card).toMatchObject({historical:true, title:'Published launch', requestId:request.id});
    expect(history.followUps[0].body).toBe('Revisit next week.');
    expect(history.reviews).toHaveLength(2);
    expect(history.bookmarks[0]).toMatchObject({cardId:decision.id,saved:true});
    expect(JSON.stringify(history)).not.toContain(request.progress.ownerMove.what);
    expect(JSON.stringify(history)).not.toContain(link.url);
    expect(JSON.stringify(records)).not.toContain(request.id);
    expect(JSON.stringify(records)).not.toContain(request.progress.ownerMove.what);
    expect(() => write({action:'seen',cardId:product.id,expectedReviewId:null},closed)).toThrow();
    expect(() => write({action:'seen-group',focus:decision.focus,cardId:decision.id},closed)).toThrow();
    const erased = renderReviewStack(records,{automaticSources:[]});
    expect([erased.cards,erased.followUps,erased.reviews,erased.groups,erased.bookmarks]).toEqual([[],[],[],[],[]]);
    expect(renderReviewStack(records,{...closed,redactText:s => s === request.id ? 'private' : s}).cards).toEqual([]);
    write({action:'undo-group',groupId},closed);
    expect(renderReviewStack(records,closed).reviews).toHaveLength(0);
    write({action:'bookmark',cardId:decision.id,revision:1,saved:false},closed);
    write({action:'set-follow-up',cardId:product.id,followUpId:note,closed:true,revision:1},closed);
    const latest = renderReviewStack(records,closed);
    expect(latest.cards.map(c=>c.id)).toEqual([product.id]);
    expect(latest.followUps[0].closedAt).toBe(revision);
    expect(renderReviewStack(records,open).cards.some(card => card.historical)).toBe(false);
    const tombstone: ReviewStackRecord = {kind:'stack-card',key:product.id,deleted:true,value:null,hash:'removed',revision:'1'};
    expect(renderReviewStack([...records,tombstone],closed).followUps).toEqual([]);
  });

});
