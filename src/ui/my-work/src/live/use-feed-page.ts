import { useEffect, useState } from 'react'
import { ACTIVE_SOURCE } from '@/store'
import type { FeedCollection, FeedIndexRecord } from '../../../../shared/work-feed-stream.ts'
import { mergeFeedBatch, positionOf, type FeedPosition } from './work-feed-view'

interface Page {
  items: FeedIndexRecord[]
  nextCursor: string | null
  end?: FeedPosition
  loaded: boolean
  failed: boolean
  live: boolean | null
  watermark: string
}
const empty: Page = {items: [], nextCursor: null, loaded: false, failed: false, live: null, watermark: ''}

/** Only the selected collection is subscribed. Each query owns its rows and permission lifetime. */
export function useFeedPage(collection: FeedCollection, query: URLSearchParams) {
  const base = query.toString()
  const [cursors, setCursors] = useState<{query: string; stack: Array<{cursor: string; position: FeedPosition}>}>({query: base, stack: []})
  const stack = cursors.query === base ? cursors.stack : []
  const boundary = stack.at(-1)
  const before = boundary?.cursor ?? ''
  const [attempt, setAttempt] = useState(0)
  const identity = JSON.stringify([collection, base, before, attempt])
  const [page, setPage] = useState({...empty, identity: ''})
  const current = page.identity === identity ? page : empty
  useEffect(() => {
    const params = new URLSearchParams(base)
    if (before) params.set('before', before)
    const initial = {...empty, identity}
    const ranked = params.get('order') === 'for-you'
    const limit = Number(params.get('limit') || 40)
    setPage(initial)
    if (!ACTIVE_SOURCE.subscribeFeed) {
      setPage({...initial, failed: true})
      return
    }
    return ACTIVE_SOURCE.subscribeFeed(collection, params, {
      page: p => {
        const last = p.items.at(-1)
        setPage({...initial, loaded: true, watermark: p.watermark, items: p.items, nextCursor: p.nextCursor, end: last ? positionOf(last, ranked) : undefined})
      },
      batch: (packet, watermark) => setPage(p => {
        if (packet.page) {
          const last = packet.upserts.at(-1)
          return {...p, watermark, items: packet.upserts, nextCursor: packet.page.nextCursor, end: last ? positionOf(last, ranked) : undefined}
        }
        return {...p, watermark, ...mergeFeedBatch(p, packet, ranked, limit, boundary?.position)}
      }),
      clear: () => {
        setPage(initial)
        if (before) setCursors({query: base, stack: []})
      },
      error: () => setPage({...initial, failed: true}),
      live: live => setPage(p => ({...p, live})),
    })
  }, [base, before, boundary, collection, identity])
  return {
    ...current,
    next: current.nextCursor && current.end ? () => setCursors({query: base, stack: [...stack, {cursor: current.nextCursor!, position: current.end!}]}) : null,
    previous: before ? () => setCursors({query: base, stack: stack.slice(0, -1)}) : null,
    retry: () => setAttempt(v => v + 1),
  }
}
export type ReadingFeedPage = ReturnType<typeof useFeedPage>

/** A detail, source or locator has precisely the same lifetime as its pinned URL. */
export function useFeedRead<T>(href: string | null) {
  const [read, setRead] = useState<{href: string; value?: T; failed?: boolean} | null>(null)
  useEffect(() => {
    if (!href) return
    const controller = new AbortController()
    void fetch(href, {signal: controller.signal, cache: 'no-store', credentials: 'same-origin'})
      .then(async response => {
        if (!response.ok) throw new Error()
        const value = await response.json() as T
        if (!controller.signal.aborted) setRead({href, value})
      }).catch(() => { if (!controller.signal.aborted) setRead({href, failed: true}) })
    return () => controller.abort()
  }, [href])
  return read?.href === href ? read : null
}

export class FeedSaveError extends Error {}

export function feedSaveFailure(error: unknown) {
  return error instanceof FeedSaveError ? error.message : 'Could not save this change.'
}

export async function postFeed(path: string, body: unknown) {
  const response = await fetch('/api/work-view/feed/' + path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body),
  })
  if (!response.ok) {
    if (response.status === 409) throw new FeedSaveError('This item changed. Open the current version and try again.')
    if (response.status === 403) throw new FeedSaveError('You do not have permission to save this change.')
    throw new FeedSaveError('Could not save this change.')
  }
  return await response.json() as {id?: string; revision?: string; seenRevision?: string}
}
