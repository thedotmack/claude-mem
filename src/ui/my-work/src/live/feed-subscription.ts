import {
  FEED_COLLECTIONS, FEED_STREAM_EVENTS, type FeedCollection, type FeedIndexRecord,
  type FeedStreamBatch, type FeedStreamPage, type FeedStreamReady,
} from '../../../../shared/work-feed-stream.ts'
import { notifySharedViewer, viewerSessionOwner } from './shared-viewer-session.ts'

import type { FeedListener } from './work-data-source.ts'

interface SubscriptionOptions {
  read?: typeof fetch
  connect?: (url: string) => EventSource
  owner?: string | null
}

/** Read one page, then consume committed content. EventSource supplies Last-Event-ID
 * on transport reconnect. Only an invalidated cursor starts a new page read. */
export function subscribeFeed(
  collection: FeedCollection, query: URLSearchParams, listener: FeedListener, options: SubscriptionOptions = {},
): () => void {
  const read = options.read ?? fetch
  const connect = options.connect ?? (url => new EventSource(url))
  const controller = new AbortController()
  const base = '/api/work-view/feed/'
  const owner = options.owner === undefined ? viewerSessionOwner() : options.owner
  const expectedKind = FEED_COLLECTIONS[collection]
  const validRecord = (r: FeedIndexRecord) => r && r.kind === expectedKind && r.key === r.value?.id
    && typeof r.key === 'string' && typeof r.revision === 'string'
  let activeStream: EventSource | null = null

  const closeStream = () => {
    activeStream?.close()
    activeStream = null
  }

  const fail = () => {
    closeStream()
    listener.clear()
    listener.live(false)
    listener.error()
  }

  async function bootstrap() {
    try {
      const response = await read(base + collection + '?' + query, {
        credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        headers: owner ? { 'X-Work-Session': owner } : undefined,
      })
      if (!response.ok) throw new Error('Feed page unavailable')
      const page = await response.json() as FeedStreamPage
      if (controller.signal.aborted) return
      if (typeof page.watermark !== 'string' || !page.watermark || !Array.isArray(page.items)
        || !page.items.every(validRecord)) throw new Error('Invalid feed page')
      listener.page(page)
      const params = new URLSearchParams(query)
      if (!params.has('order')) for (const key of ['before', 'limit']) params.delete(key)
      params.set('collection', collection)
      params.set('after', page.watermark)
      if (owner) params.set('session', owner)
      const stream = connect(base + 'events?' + params)
      activeStream = stream
      let lastCursor = page.watermark

      stream.addEventListener(FEED_STREAM_EVENTS.batch, raw => {
        const event = raw as MessageEvent
        if (activeStream !== stream || event.lastEventId === lastCursor) return
        try {
          const batch: FeedStreamBatch = JSON.parse(String(event.data))
          if (!event.lastEventId || !Array.isArray(batch.upserts) || !batch.upserts.every(validRecord)
            || !Array.isArray(batch.removed) || !batch.removed.every(key => typeof key === 'string')) {
            throw new Error('Invalid feed change')
          }
          listener.batch(batch, event.lastEventId)
          lastCursor = event.lastEventId
        } catch { fail() }
      })

      stream.addEventListener(FEED_STREAM_EVENTS.ready, raw => {
        const event = raw as MessageEvent
        if (activeStream !== stream) return
        try {
          const ready: FeedStreamReady = JSON.parse(String(event.data))
          listener.live(ready.upstreamLive === true)
        } catch { fail() }
      })

      stream.addEventListener(FEED_STREAM_EVENTS.reset, () => {
        if (activeStream !== stream) return
        closeStream()
        listener.clear()
        listener.live(false)
        void bootstrap()
      })
      stream.onerror = () => {
        if (activeStream !== stream) return
        listener.live(false)
        if (owner) notifySharedViewer('cmem:session-check')
        // CLOSED is terminal (for example access was refused during reconnect).
        // CONNECTING retains the authorized page while the browser retries.
        if (stream.readyState === 2) fail()
      }
    } catch {
      if (!controller.signal.aborted) fail()
    }
  }

  void bootstrap()
  return () => {
    controller.abort()
    closeStream()
  }
}
