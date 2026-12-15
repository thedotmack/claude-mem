import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { ArrowUpRightIcon, ExpandIcon, SignpostIcon } from 'lucide-react'
import { CRITERION_LABELS } from '../../../../shared/delivery-inspection.ts'
import type { ReviewStackCard, ReviewStackMode } from '../../../../shared/review-stack.ts'
import { withLocalApiTokenQuery } from '../../../local-api-token-client'
import { workerMediaSource } from './observation-media/worker-media-source'
import { reviewAttachmentId } from './observation-media/media'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useI18n, interpolate } from '@/lib/i18n'
import { localReviewOriginal, originalHttps, privateReviewThumbnail } from '@/live/review-stack-client'
import { GROUP_HOLD_MS, horizontalTravel } from '@/live/review-stack-deck'

// Work products may be hundreds of MiB. Keep their original link, but don't load a full-size original just to draw a preview.
const MAX_LOCAL_PREVIEW_BYTES = 8 * 1024 * 1024

/** Private thumbnails need the same fetch wrapper as the deck, even on the local worker. */
function usePreview(card: ReviewStackCard, retry: number) {
  const candidate = card.preview ?? card.imageData
  const local = card.localPreview === card.localSource ? localReviewOriginal(card.localPreview) : undefined
  const attachment = reviewAttachmentId(candidate)
  const privatePath = privateReviewThumbnail(card.id, candidate) ?? (candidate ? undefined : local)
  const [result, setResult] = useState<{ path: string; url?: string; failed?: boolean }>()
  useEffect(() => {
    if (!privatePath) return
    const controller = new AbortController()
    let objectUrl: string | undefined
    void fetch(privatePath, { signal: controller.signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error' }).then(async response => {
      if (!response.ok) throw new Error('Preview unavailable')
      if (privatePath === local) {
        const length = Number(response.headers.get('Content-Length'))
        if (!Number.isSafeInteger(length) || length < 1 || length > MAX_LOCAL_PREVIEW_BYTES) {
          void response.body?.cancel().catch(() => {})
          if (!controller.signal.aborted) setResult({ path: privatePath })
          return
        }
      }
      if (!/^image\/(?:png|jpeg|webp|gif)$/i.test(response.headers.get('Content-Type')?.split(';')[0] ?? '')) throw new Error('Preview unavailable')
      const image = await response.blob()
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(image)
      setResult({ path: privatePath, url: objectUrl })
    }).catch(() => { if (!controller.signal.aborted) setResult({ path: privatePath, failed: true }) })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [privatePath, local, retry])
  if (privatePath) return result?.path === privatePath ? result : { url: undefined, failed: false }
  const inline = candidate && /^data:image\/(?:png|jpeg|webp);base64,/i.test(candidate)
  return { url: attachment ? workerMediaSource.thumbnailUrl(attachment) : inline ? candidate : originalHttps(candidate), failed: false }
}

function CardOriginal({ card, onInteraction }: { card: ReviewStackCard; onInteraction: (active: boolean) => void }) {
  const { t } = useI18n()
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    if (expanded) { onInteraction(true); return () => onInteraction(false) }
  }, [expanded, onInteraction])
  const [retry, setRetry] = useState(0)
  const [broken, setBroken] = useState(false)
  const preview = usePreview(card, retry)
  const local = localReviewOriginal(card.localSource)
  const source = local ? withLocalApiTokenQuery(local) : originalHttps(card.source)
  const downloads = local && source !== local
  const libraryVersion = card.key.startsWith('auto-file:asset_')
  return <>
    {preview.url && !broken && <Button variant="bare" type="button" className="stack-preview" aria-label={interpolate(t('Enlarge {title}'), { title: card.title })} onClick={() => setExpanded(true)}>
      <img src={preview.url} alt={card.title} decoding="async" draggable={false} referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      <ExpandIcon aria-hidden="true" className="stack-expand" />
    </Button>}
    {(preview.failed || broken) && <p className="flex items-center gap-2 text-sm">{t('Preview unavailable.')} <Button size="sm" variant="outline" onClick={() => { setBroken(false); setRetry(value => value + 1) }}>{t('Retry preview')}</Button></p>}
    {card.findings?.length ? <details className="rounded-md border p-3 text-sm">
      <summary className="cursor-pointer font-medium">{t('Requirement checks')}</summary>
      <dl className="mt-3 space-y-3">
        {card.findings.map((finding,index) => <div key={index}>
          <dt className="font-medium" dir="auto">{finding.criterion}</dt>
          <dd className="mt-1"><strong>{t(CRITERION_LABELS[finding.result])}</strong></dd>
          <dd className="text-muted-foreground" dir="auto">{finding.evidence}</dd>
        </div>)}
      </dl>
    </details> : null}
    {card.excerpt && <blockquote className="stack-excerpt" dir="auto">{card.excerpt}</blockquote>}
    {!source && card.key.startsWith('auto-file:') && <p className="text-sm text-muted-foreground">{libraryVersion ? t('The viewing copy opens on the computer that captured it.') : t('The original opens on the computer that created it.')}</p>}
    <div className="flex flex-wrap gap-x-4">
      {source && <a className="stack-source" href={source} target="_blank" rel="noreferrer">{libraryVersion ? t('Open viewing copy') : downloads ? t('Download original') : t('Open original')}<ArrowUpRightIcon size={16} aria-hidden="true" /></a>}
      {card.requestId && <a className="stack-source" href={`?view=requests&request=${encodeURIComponent(card.requestId)}`}>{t('Open request')}</a>}
    </div>
    {expanded && preview.url && <Dialog open onOpenChange={open => { if (!open) setExpanded(false) }}>
      <DialogContent className="max-h-[92svh] overflow-auto sm:max-w-4xl" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>{card.title}</DialogTitle></DialogHeader>
        <img className="mx-auto max-h-[72svh] max-w-full object-contain" alt={card.title} src={preview.url} referrerPolicy="no-referrer" />
      </DialogContent>
    </Dialog>}
  </>
}

type Press = { id: number | 'keyboard'; startX: number; startY: number; startedAt: number; width: number; button: boolean }

export function ReviewCard({ card, mode, disabled, onSeen, onGroup, onBrowse, onInteraction, children }: {
  card: ReviewStackCard; mode: ReviewStackMode; disabled: boolean; onSeen: () => void; onGroup: () => void
  onBrowse: (step: number) => void; onInteraction: (active: boolean) => void; children: ReactNode
}) {
  const { t } = useI18n()
  const press = useRef<Press | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const consumed = useRef(false)
  const [holding, setHolding] = useState(false)
  const [travel, setTravel] = useState(0)
  const callbacks = useRef({ onSeen, onGroup, onBrowse })
  useLayoutEffect(() => { callbacks.current = { onSeen, onGroup, onBrowse } }, [onSeen, onGroup, onBrowse])

  function disarm() { clearTimeout(timer.current); timer.current = undefined; setHolding(false) }
  function cancel() {
    disarm(); setTravel(0)
    if (press.current) { press.current = null; onInteraction(false) }
  }
  function abandon() { if (press.current) consumed.current = true; cancel() }
  function arm() {
    if (timer.current !== undefined) return
    setHolding(true)
    timer.current = setTimeout(() => {
      if (!press.current) return
      // A completed bulk gesture consumes its release, even if another card appears under the pointer.
      abandon()
      if (!document.hidden) callbacks.current.onGroup()
    }, GROUP_HOLD_MS)
  }
  useLayoutEffect(() => { abandon() }, [card.id, disabled, mode])
  useEffect(() => {
    const hidden = () => { if (document.hidden) abandon() }
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') abandon() }
    const second = (event: globalThis.PointerEvent) => { if (press.current && event.pointerId !== press.current.id) abandon() }
    window.addEventListener('blur', abandon)
    document.addEventListener('visibilitychange', hidden)
    document.addEventListener('keydown', escape)
    document.addEventListener('pointerdown', second, true)
    return () => {
      clearTimeout(timer.current)
      if (press.current) onInteraction(false)
      window.removeEventListener('blur', abandon)
      document.removeEventListener('visibilitychange', hidden)
      document.removeEventListener('keydown', escape)
      document.removeEventListener('pointerdown', second, true)
    }
  }, [])
  function pointerDown(event: PointerEvent<HTMLElement>) {
    if (disabled || !event.isPrimary || event.button !== 0) return
    consumed.current = false
    const target = event.target as Element
    const button = !!target.closest('[data-review-seen]')
    if (!button && target.closest('a,input,textarea,select,details,button:not(.stack-preview)')) return
    press.current = { id: event.pointerId, startX: event.clientX, startY: event.clientY, startedAt: event.timeStamp, width: event.currentTarget.clientWidth, button }
    onInteraction(true)
    if (button) { target.setPointerCapture(event.pointerId); arm() }
  }
  function pointerMove(event: PointerEvent<HTMLElement>) {
    const active = press.current
    if (active?.id !== event.pointerId) return
    const x = event.clientX - active.startX
    const y = event.clientY - active.startY
    if (active.button) { if (Math.hypot(x, y) > 15) abandon(); return }
    if (Math.abs(x) > 10 && Math.abs(x) > Math.abs(y) * 1.15) {
      // Touch already belongs to the pressed child. Its moves and release bubble here even outside the card.
      // Transferring that capture emits a lostpointercapture on the child in the middle of the swipe.
      if (!(event.target as Element).hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId)
      setTravel(Math.max(-44, Math.min(44, x * 0.3)))
    }
    if (mode === 'work' && x > 0 && horizontalTravel(x, y, active.width)) arm()
    else if (timer.current) disarm()
  }
  function pointerUp(event: PointerEvent<HTMLElement>) {
    const active = press.current
    if (active?.id !== event.pointerId) return
    const x = event.clientX - active.startX
    const y = event.clientY - active.startY
    cancel()
    if (active.button) { if (Math.hypot(x, y) > 15) consumed.current = true; return }
    const flick = Math.abs(x) >= 26 && Math.abs(x) > Math.abs(y) * 1.15 && Math.abs(x) / Math.max(1, event.timeStamp - active.startedAt) >= 0.5
    if (!flick && !horizontalTravel(x, y, active.width)) return
    consumed.current = true
    if (mode === 'browse') callbacks.current.onBrowse(x < 0 ? 1 : -1)
    else if (x > 0) callbacks.current.onSeen()
  }
  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (disabled || event.metaKey || event.altKey || event.ctrlKey) return
    const target = event.target as Element
    if (target.closest('[data-review-seen]') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      if (event.repeat || press.current) return
      consumed.current = false
      press.current = { id: 'keyboard', startX: 0, startY: 0, startedAt: event.timeStamp, width: 0, button: true }
      onInteraction(true)
      arm()
    } else if (event.target === event.currentTarget && !event.repeat) {
      if (mode === 'browse' && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); onBrowse(event.key === 'ArrowRight' ? 1 : -1) }
      if (mode === 'work' && event.key === 'ArrowRight') { event.preventDefault(); onSeen() }
    }
  }

  return <article className="stack-card" tabIndex={0} aria-label={card.title}
    style={travel ? { transform: `translateX(${travel}px)` } : undefined}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp}
    onPointerCancel={event => { if (press.current?.id === event.pointerId) abandon() }}
    onLostPointerCapture={event => { if (press.current?.id === event.pointerId && !event.currentTarget.hasPointerCapture(event.pointerId)) abandon() }}
    onPointerLeave={event => { if (press.current?.id === event.pointerId && !press.current.button && !event.currentTarget.hasPointerCapture(event.pointerId)) abandon() }}
    onClickCapture={event => { if (consumed.current) { consumed.current = false; event.preventDefault(); event.stopPropagation() } }}
    onKeyDown={keyDown} onKeyUp={event => { if (press.current?.id === 'keyboard' && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); cancel(); onSeen() } }}
    onBlur={() => { if (press.current?.id === 'keyboard') abandon() }}>
    <CardOriginal key={card.id} card={card} onInteraction={onInteraction} />
    <div className="stack-copy"><span className="text-sm font-medium text-muted-foreground" dir="auto">{card.focus}</span>
      <h2 className="text-xl font-semibold leading-tight" dir="auto">{card.title}</h2>
      {card.category === 'decision' ? <div className="stack-decision">
        <span className="flex items-center gap-2 text-sm font-semibold"><SignpostIcon aria-hidden="true" size={17} />{t('Your move')}</span>
        <p dir="auto">{card.what}</p>
      </div> : <p dir="auto">{card.what}</p>}
      {card.context && <p className="text-sm text-muted-foreground" dir="auto">{card.context}</p>}
    </div>
    {holding && <p className="stack-hold" role="status">{interpolate(t('Hold to mark {focus} seen'), { focus: card.focus })}<i aria-hidden="true" /></p>}
    {children}
  </article>
}
