import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectionQuery, feedHref, mergeFeedBatch, positionOf, readFeedPlace, type EntryRecord } from './work-feed-view.ts'
import { encodeFeedCursor } from '../../../../shared/work-feed-cursor.ts'

const ref = {kind: 'prompt', device: 'phone', row: '1'} as const
function entry(key: number, revision = '1', rank = 0): EntryRecord {
  const id = 'entry-' + key
  return {kind: 'feed-entry', key: id, revision, rank, writer: 'phone', value: {id, createdAt: key, originDeviceId: 'phone',
    headline: 'Change ' + key, body: '', request: ref, evidence: [ref], cause: '', purpose: '', assetIds: [],
    scopes: {projectIds: ['docs'], agentIds: [], personIds: [], focusIds: [], instructionIds: []}}}
}

test('Library sends all seven dimensions in one query and preserves them through asset detail', () => {
  const filters = {project: 'team/site', agent: 'writer', person: 'alex', focus: 'launch', type: 'spreadsheet',
    since: '2026-11-18', until: '2026-11-19'}
  const library = new URL(feedHref(new URL('https://example.org/work?theme=dark'), 'library', {filters}))
  const detail = new URL(feedHref(library, 'library', {id: 'abc'}))
  assert.equal(detail.pathname, '/work')
  assert.equal(detail.searchParams.get('asset'), 'abc')
  const query = collectionQuery(readFeedPlace(detail).filters, true)
  assert.deepEqual([...query.keys()].sort(), Object.keys(filters).sort())
  assert.equal(query.get('since'), String(new Date(2026, 10, 18).getTime()))
  assert.equal(query.get('until'), String(new Date(2026, 10, 19, 23, 59, 59, 999).getTime()))
  const feed = new URL(feedHref(detail, 'feed', {id: 'update'}))
  assert.deepEqual([...feed.searchParams.keys()].sort(), ['entry', 'theme', 'view'])
})

test('root Feed links retain the selected perspective and scope through detail and Back', () => {
  const original = new URL('https://example.org/work?wfPerspective=projects&wfProject=docs')
  const detail = new URL(feedHref(original, 'feed', {id: 'one', hash: 'sources'}))
  assert.deepEqual(readFeedPlace(detail), {perspective: 'projects', filters: {project: 'docs'}})
  assert.equal(detail.hash, '#sources')
  assert.equal(new URL(feedHref(detail, 'feed')).searchParams.has('entry'), false)
})

test('bounded push updates use the displaced page boundary and keep late older updates out of a paged window', () => {
  const last = entry(8)
  const initial = {items: [entry(10), entry(9), last], nextCursor: encodeFeedCursor(8, last.key), end: positionOf(last, false)}
  const pushed = mergeFeedBatch(initial, {upserts: Array.from({length: 75}, (_, i) => entry(i + 11)), removed: []}, false, 3)
  assert.deepEqual(pushed.items.map(r => r.key), ['entry-85', 'entry-84', 'entry-83'])
  assert.equal(pushed.nextCursor, encodeFeedCursor(83, 'entry-83'))
  const older = {items: [entry(82), entry(81), entry(80)], nextCursor: encodeFeedCursor(80, 'entry-80'), end: positionOf(entry(80), false)}
  const next = mergeFeedBatch(older, {upserts: [entry(86), entry(17), entry(81, '2')], removed: ['entry-80']}, false, 3, pushed.end)
  assert.deepEqual(next.items.map(r => [r.key, r.revision]), [['entry-82', '1'], ['entry-81', '2']])
  assert.equal(next.nextCursor, encodeFeedCursor(81, 'entry-81'))
})

test('same-revision action changes and seen markers replace displayed content; stale replay cannot rewind a revision', () => {
  const prior = {...entry(7, '11'), seenRevision: '10'}
  const fresh = {...entry(7, '11'), seenRevision: '11'}
  const page = mergeFeedBatch({items: [prior], nextCursor: null}, {upserts: [fresh, entry(7, '9')], removed: []}, false, 40)
  assert.equal(page.items[0].seenRevision, '11')
  assert.deepEqual(mergeFeedBatch(page, {upserts: [], removed: [prior.key]}, false, 40).items, [])
})
