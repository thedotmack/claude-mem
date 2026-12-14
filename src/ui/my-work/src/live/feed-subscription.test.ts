import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import { createLocalSource } from './local-source.ts'
import { FEED_STREAM_EVENTS as events } from '../../../../shared/work-feed-stream.ts'

class Stream extends EventTarget {
  readyState = 1
  onerror: (() => void) | null = null
  close() { this.readyState = 2 }
  send(type: string, cursor: string, data: unknown) {
    this.dispatchEvent(new MessageEvent(type, {data: JSON.stringify(data), lastEventId: cursor}))
  }
}

test('a Feed page consumes pushed content without fetching on deltas, reconnect, or idle', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const urls: string[] = [], streams: Stream[] = [], rows = new Map<string, string>()
  const delivered: string[] = []
  const live: boolean[] = []
  const record = (revision: string) => ({
    key: 'entry', kind: 'feed-entry' as const, revision, value: {id: 'entry', body: 'Text ' + revision},
  })
  let pages = 0
  const listener: import('./work-data-source.ts').FeedListener = {
    page: p => { for (const row of p.items) rows.set(row.key, row.revision) },
    batch: (batch, watermark) => {
      delivered.push(watermark)
      for (const row of batch.upserts) rows.set(row.key, row.revision)
      for (const key of batch.removed) rows.delete(key)
    },
    clear: () => rows.clear(), live: v => live.push(v), error: () => assert.fail('unexpected error'),
  }
  const source = createLocalSource({
    sharedOwner: 'alice',
    fetchImpl: async (url, init) => {
      assert.equal(new Headers(init?.headers).get('X-Work-Session'), 'alice')
      urls.push(String(url))
      return Response.json({items: pages++ ? [] : [record('1')], watermark: 'replica.' + pages, nextCursor: null})
    },
    eventSourceFactory: url => {
      urls.push(url)
      const stream = new Stream()
      streams.push(stream)
      return stream as unknown as EventSource
    },
  })
  const stop = source.subscribeFeed!('entries', new URLSearchParams({project: 'docs'}), listener)
  await setImmediate()
  assert.equal(rows.get('entry'), '1')
  const first = streams[0]
  assert.equal(urls[0], '/api/work-view/feed/entries?project=docs')
  assert.match(urls[1], /after=replica.1&session=alice/)
  first.send(events.ready, 'replica.1', {upstreamLive: true})
  first.send(events.batch, 'replica.2', {upserts: [record('2')], removed: []})
  first.send(events.batch, 'replica.2', {upserts: [], removed: ['entry']})
  assert.equal(rows.get('entry'), '2')
  // A linked source can change while the parent still has the same revision.
  first.send(events.batch, 'replica.2b', {upserts: [record('2')], removed: []})
  assert.deepEqual(delivered, ['replica.2', 'replica.2b'])
  first.onerror?.()
  first.send(events.ready, 'replica.2', {upstreamLive: false})
  first.send(events.batch, 'replica.3', {upserts: [], removed: ['entry']})
  assert.deepEqual(live, [true, false, false])
  assert.equal(rows.size, 0)
  await setImmediate()
  t.mock.timers.tick(10 * 60_000)
  await setImmediate()
  assert.equal(urls.length, 2)

  first.send(events.batch, 'replica.4', {upserts: [record('3')], removed: []})
  first.send(events.reset, '', {})
  assert.equal(rows.size, 0)
  await setImmediate()
  assert.equal(pages, 2)
  first.send(events.batch, 'replica.5', {upserts: [record('4')], removed: []})
  assert.equal(rows.size, 0)
  stop()
  assert.ok(streams.every(s => s.readyState === 2))
})
