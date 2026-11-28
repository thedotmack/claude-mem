// After ship (decision 4): a shipped request's open follow-ups, each one actionable, in the request's drawer
// (components/request-detail.tsx). Kept from the request card, whose last use, the focus area page's Cards board, design
// pass Phase 8 took away.
import { useEffect, useRef, useState } from 'react'
import { BookOpenIcon, CheckIcon, MegaphoneIcon, TagIcon, Undo2Icon } from 'lucide-react'
import { interpolate, useI18n } from '@/lib/i18n'
import { SaveButton } from '@/components/save-button'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Req } from '@/spec/req'
import type { Request } from '@/data'
import { requestById, useStore, useWorkModel } from '@/store'
import type { Translate } from './bits'

type FollowUp = Request['followUps'][number]

/** Each follow-up tag as a small chip with its own mark (c-request-card-open-follow-ups M), sized to its words. */
const FOLLOW_UP_TAG: Record<FollowUp['tag'], { words: (t: Translate) => string; Icon: typeof BookOpenIcon }> = {
  Docs: { words: (t) => t('Docs'), Icon: BookOpenIcon },
  Promo: { words: (t) => t('Promo'), Icon: MegaphoneIcon },
  Other: { words: (t) => t('Other'), Icon: TagIcon },
}

function FollowUpTag({ tag }: { tag: FollowUp['tag'] }) {
  const { t } = useI18n()
  const { words, Icon } = FOLLOW_UP_TAG[tag]
  return (
    <span className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-md border border-control-edge px-2 text-xs text-muted-foreground">
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {words(t)}
    </span>
  )
}

/**
 * After ship (decision 4): the open Docs, Promo and Other follow-ups, each one actionable. Nothing renders when none
 * are open. The words wrap (c-request-card-open-follow-ups: one cut line). "Done" saves through the store's one path
 * for follow-ups, which is the sample's (`updateSampleRequest`); live work has no follow-up save path, so live rows say
 * so instead of offering a button that cannot save. A row marked done stays in place, struck through, with "Saved"
 * and Undo, until the next data refresh brings this request again: no timer (plan Phase 5). Every open one is listed.
 *
 * The pressed button goes away with its row's state (Done becomes Undo, Undo becomes Done), so focus moves to the
 * button that took its place instead of falling to the page, and "Saved" is said once, by the row's own status region,
 * which is there before the save so its change is what a screen reader announces (Q7).
 */
export function OpenFollowUps({ request }: { request: Request }) {
  const { t } = useI18n()
  const { sourceKind } = useWorkModel()
  const canSave = sourceKind === 'sample'
  // Rows marked done here, with the version of the request their save produced. A newer version from anywhere else is
  // the next data refresh, and the rows go; this view's own saves carry them forward.
  const [finished, setFinished] = useState<{ text: string; savedIn: Request }[]>([])
  const stillShown = finished.filter((row) => row.savedIn === request)
  if (stillShown.length !== finished.length) setFinished(stillShown)
  // Each row's one button (Done, or Undo once saved), by the follow-up's words, and the row whose button takes focus
  // once the save that swapped it has drawn.
  const actionButtons = useRef(new Map<string, HTMLButtonElement>())
  const focusAfterSave = useRef<string | null>(null)
  useEffect(() => {
    const button = focusAfterSave.current === null ? undefined : actionButtons.current.get(focusAfterSave.current)
    if (!button) return
    focusAfterSave.current = null
    button.focus()
  })
  const actionRef = (text: string) => (button: HTMLButtonElement | null) => {
    if (button) actionButtons.current.set(text, button)
    else actionButtons.current.delete(text)
  }
  const isFinishedHere = (followUp: FollowUp) => stillShown.some((row) => row.text === followUp.text)
  const rows = request.followUps.filter((followUp) => !followUp.done || isFinishedHere(followUp))
  const openCount = rows.filter((followUp) => !followUp.done).length
  if (request.state !== 'shipped' || rows.length === 0) return null
  // Every save here goes through the sample's one writer; the version it produced is what the rows remember.
  const saveFollowUps = (change: (followUps: FollowUp[]) => FollowUp[], keep: (rows: { text: string }[]) => { text: string }[]) => {
    useStore.getState().updateSampleRequest(request.id, (current) => {
      const followUps = change(current.followUps)
      // Finishing a follow-up moves the next step on to the next open one, so the card never names finished work.
      const stillOpen = followUps.find((followUp) => !followUp.done)
      return { ...current, followUps, next: stillOpen ? { who: 'human', text: stillOpen.text } : { who: 'bot', text: t('Nothing left after ship') } }
    })
    const savedIn = requestById(request.id)
    if (!savedIn) throw new Error(`Request ${request.id} left the model while its follow-up was saved`)
    setFinished((current) => keep(current).map((row) => ({ text: row.text, savedIn })))
  }
  const markDone = (text: string) => {
    focusAfterSave.current = text
    saveFollowUps(
      (followUps) => followUps.map((followUp) => followUp.text === text ? { ...followUp, done: true } : followUp),
      (current) => [...current, { text }],
    )
  }
  const undo = (text: string) => {
    focusAfterSave.current = text
    saveFollowUps(
      (followUps) => followUps.map((followUp) => followUp.text === text ? { ...followUp, done: false } : followUp),
      (current) => current.filter((row) => row.text !== text),
    )
  }
  return (
    <Req ids={['R5.7']}>
      <div className="space-y-1">
        <p className="section-label">{interpolate(t('Open after ship · {count}'), { count: openCount })}</p>
        <ul className="divide-y divide-border/70">
          {rows.map((followUp) => (
            // Tag, words (they wrap), then the row's status and its one button at the right end.
            <li key={followUp.text} data-follow-up={followUp.done ? 'saved' : 'open'}
              className="grid min-h-11 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-1.5 text-sm">
              <FollowUpTag tag={followUp.tag} />
              <span className={cn('[overflow-wrap:anywhere]', followUp.done && 'text-muted-foreground line-through')}>{followUp.text}</span>
              <span className="flex items-center gap-2">
                <span role="status" className={cn('inline-flex items-center gap-1.5 text-xs text-shipped-foreground', !followUp.done && 'sr-only')}>
                  {followUp.done && <><CheckIcon aria-hidden="true" className="size-3.5" />{t('Saved')}</>}
                </span>
                {followUp.done ? (
                  <SaveButton key="undo" ref={actionRef(followUp.text)} className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'shrink-0')} icon={<Undo2Icon />} onClick={() => undo(followUp.text)}>{t('Undo')}</SaveButton>
                ) : canSave && (
                  <SaveButton key="done" ref={actionRef(followUp.text)} className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'shrink-0')} icon={<CheckIcon />} onClick={() => markDone(followUp.text)}>{t('Done')}</SaveButton>
                )}
              </span>
            </li>
          ))}
        </ul>
        {!canSave && <p className="text-xs text-muted-foreground">{t('These can’t be marked done from My Work yet.')}</p>}
      </div>
    </Req>
  )
}
