// The build story's two numbers (c-work-today-panel, design pass Phase 7's Build story page): how many requests wait on
// the owner and how many are still open, counted from the requests the screen shows (live/build-story.ts storyNumbers).
// A focus area's recap (pages/focus-area.tsx TodayPanel) and the Build story page (pages/build-story.tsx) lead with them.
import { t } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { type Request } from '@/data'
import { storyNumbers } from '@/live/build-story'

/**
 * The numbers, in monospace. The plan's "shipped within the story's period" is left out: the story records no period
 * (live/build-story.ts storyNumbers).
 */
export function StoryNumbers({ requests }: { requests: Request[] }) {
  const { waiting, stillOpen } = storyNumbers(requests)
  const numbers = [
    { label: t('waiting on you'), count: waiting, dot: 'bg-attention-foreground' },
    { label: t('still open'), count: stillOpen, dot: 'bg-working-foreground' },
  ]
  return (
    <dl className="grid grid-cols-2 gap-2">
      {numbers.map(({ label, count, dot }) => (
        <div key={label} className="flex flex-col-reverse gap-0.5 rounded-lg border border-border/70 px-3 py-2">
          <dt className="flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dot)} />{label}</dt>
          <dd className="text-2xl font-semibold mono-number">{count}</dd>
        </div>
      ))}
    </dl>
  )
}
