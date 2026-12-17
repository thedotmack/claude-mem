// Build story (`?view=build-story`; design pass Phase 7, Codex D12): the saved narrative request-progress writes from
// memory, as a reading page reached from Past focus (its crumb, App.tsx) instead of a sheet over Home. The panel leads
// with when it was written and its newest dated entries; then the full recap, the work still open, what it learned
// about how the owner works (the same records My Rules shows) and every entry by date, every word still there.
import { useId, useState } from 'react'
import { HistoryIcon, InboxIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleFoldTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { LeadLine } from '@/components/page-controls'
import { StoryNumbers } from '@/components/story-numbers'
import { displayRecordedDate, recordedTimeWords } from '@/lib/display-time'
import { interpolate, t, useI18n } from '@/lib/i18n'
import { READING_MEASURE } from '@/lib/reading-measure'
import { Req } from '@/spec/req'
import { useStore, useWorkModel } from '@/store'
import type { BuildStory as SavedStory, StoryChapter } from '@/live/work-data-source'
import { datedChaptersNewestFirst, datedHeading, LATEST_ENTRIES, STORY_LEARNED_NAMED, storyChapters } from '@/live/build-story'

/** A section's heading (Codex's `.sectionline h2`). */
const SECTION_TITLE_CLASS_NAME = 'text-section-title-phone md:text-section-title'

/**
 * A chapter's date (a UTC day and time in the reader's own clock, display-time.ts displayRecordedDate), and what
 * happened, from its heading.
 */
function ChapterHeading({ heading, writtenAtIso }: { heading: string; writtenAtIso: string | undefined }) {
  const { date, title } = datedHeading(heading)
  return <>{date && <span className="mr-2 text-xs font-normal text-muted-foreground mono-number">{displayRecordedDate(date, writtenAtIso)}</span>}<span>{title}</span></>
}

/**
 * The panel (Codex's `.panel` with its flag): from the saved recap and when it was written, then the newest dated
 * entries, each its day over what happened.
 */
function LatestEntries({ story, entries }: { story: SavedStory; entries: (StoryChapter & { heading: string })[] }) {
  const headingId = useId()
  const latest = entries.slice(0, LATEST_ENTRIES)
  return (
    <section aria-labelledby={headingId} data-story-latest="" className="rounded-xl border border-border bg-card px-4.5 py-4.5 shadow-panel md:px-7 md:py-6">
      <p className="flex items-center gap-1.75 text-sm font-medium text-muted-foreground">
        <HistoryIcon aria-hidden="true" className="size-4.5 shrink-0" />
        {t('From the saved recap')}
        {story.writtenAt && <><span aria-hidden="true">·</span><span className="font-normal tabular">{interpolate(t('written {date}'), { date: recordedTimeWords(story.writtenAtIso, story.writtenAt, 'time-or-day') })}</span></>}
      </p>
      <h2 id={headingId} className="mt-2.25 mb-2.25 text-panel-title-phone md:text-panel-title">{t('Latest entries')}</h2>
      {latest.length > 0 ? (
        <ul className="border-t border-border">
          {latest.map((chapter, index) => {
            const { date, title } = datedHeading(chapter.heading)
            return (
              <li key={`${index}:${chapter.heading}`} className="border-b border-input px-0.5 py-3.25 last:border-b-0 md:px-1 md:py-4.25">
                <span className="block text-row-title tabular">{displayRecordedDate(date!, story.writtenAtIso)}</span>
                <span className="mt-1 block text-sm text-muted-foreground">{title}</span>
              </li>
            )
          })}
        </ul>
      ) : <p className="border-t border-border pt-3 text-sm text-muted-foreground">{t('No dated entries in the saved story yet.')}</p>}
    </section>
  )
}

/** What it learned about how the owner works (§7, R7.3): the same records My Rules shows, the first few named. */
function WhatItLearned() {
  const { rules } = useWorkModel()
  const headingId = useId()
  const allLearned = rules.filter((rule) => rule.source === 'request-progress' && (rule.status === 'on' || rule.status === 'suggested'))
  const learned = allLearned.slice(0, STORY_LEARNED_NAMED)
  const moreLearned = allLearned.length - learned.length
  return (
    <Req ids={['R7.3']}>
      <section aria-labelledby={headingId} data-story-learned="" className="space-y-3">
        <h2 id={headingId} className={SECTION_TITLE_CLASS_NAME}>{t('What it learned about how you work')}</h2>
        {learned.length === 0 && <p className="text-muted-foreground">{t('No preferences learned yet.')}</p>}
        <ul className="space-y-2">
          {learned.map((rule) => (
            <li key={rule.id}>
              {rule.when ? interpolate(t('When {when}: {then}'), { when: rule.when, then: rule.then }) : rule.then}
              {rule.status === 'suggested' && <span className="ml-1.5 text-sm text-muted-foreground">{t('· suggested, not approved yet')}</span>}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Button variant="outline" onClick={() => useStore.getState().goToPage('rules')}>{t('Review in My Rules')}</Button>
          {moreLearned > 0 && <span className="text-sm text-muted-foreground tabular">{interpolate(t('{count} more in My Rules'), { count: moreLearned })}</span>}
        </div>
      </section>
    </Req>
  )
}

/**
 * Every entry in the story's own order (request-progress writes it oldest first), each a real heading over its
 * paragraphs under the shared fold row (G5): the newest dated one open, the rest folded, every word still there.
 */
function ByDate({ story, entries }: { story: SavedStory; entries: (StoryChapter & { heading: string })[] }) {
  const headingId = useId()
  // The last dated chapter is the newest; a closing chapter with no date (such as "What the record teaches") is not an
  // entry of its own date.
  const newest = entries.findLastIndex((chapter) => datedHeading(chapter.heading).date !== null)
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set([newest >= 0 ? newest : entries.length - 1]))
  const toggle = (index: number, next: boolean) => setOpened((current) => { const changed = new Set(current); if (next) changed.add(index); else changed.delete(index); return changed })
  return (
    <Req ids={['R7.2']}>
      <section aria-labelledby={headingId} data-story-by-date="" className="space-y-3">
        <h2 id={headingId} className={SECTION_TITLE_CLASS_NAME}>{t('By date')}</h2>
        <ol className="space-y-2">
          {entries.map((chapter, index) => (
            <li key={`${index}:${chapter.heading}`}>
              <Collapsible open={opened.has(index)} onOpenChange={(next) => toggle(index, next)}>
                <h3>
                  <CollapsibleFoldTrigger count={chapter.paragraphs.length > 1 ? interpolate(t('{count} paragraphs'), { count: chapter.paragraphs.length }) : undefined}>
                    <ChapterHeading heading={chapter.heading} writtenAtIso={story.writtenAtIso} />
                  </CollapsibleFoldTrigger>
                </h3>
                <CollapsibleContent className="space-y-2 px-3 pt-2 pb-1 text-muted-foreground">
                  {chapter.paragraphs.map((paragraph, paragraphIndex) => <p key={paragraphIndex} className={READING_MEASURE}>{paragraph}</p>)}
                </CollapsibleContent>
              </Collapsible>
            </li>
          ))}
        </ol>
      </section>
    </Req>
  )
}

/** The page; with no story saved, one line says so (the links to it are hidden then, but an address can still name it). */
export function BuildStory() {
  useI18n()
  const { buildStory: story, requests } = useWorkModel()
  if (!story) {
    return (
      <Req ids={['R12.1']}>
        <Empty className="border bg-card/60">
          <EmptyHeader>
            <EmptyMedia variant="icon"><InboxIcon /></EmptyMedia>
            <EmptyTitle>{t('No build story saved yet.')}</EmptyTitle>
            <EmptyDescription>{t('request-progress writes it when it reviews your requests from memory.')}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </Req>
    )
  }
  const chapters = storyChapters(story)
  const opening = chapters.filter((chapter) => chapter.heading === null).flatMap((chapter) => chapter.paragraphs)
  const entries = chapters.filter((chapter): chapter is StoryChapter & { heading: string } => chapter.heading !== null)
  return (
    <div className="space-y-8 md:space-y-10">
      <LeadLine>{t('The saved release history and the work still open.')}</LeadLine>
      <LatestEntries story={story} entries={datedChaptersNewestFirst(chapters)} />
      {opening.length > 0 && (
        <Req ids={['R7.2']}>
          <section aria-labelledby="story-recap-heading" data-story-recap="" className="space-y-3">
            <h2 id="story-recap-heading" className={SECTION_TITLE_CLASS_NAME}>{t('Full recap')}</h2>
            {opening.map((paragraph, index) => <p key={index} className={READING_MEASURE}>{paragraph}</p>)}
          </section>
        </Req>
      )}
      <Req ids={['R7.1']}>
        <section aria-labelledby="story-open-heading" className="space-y-3">
          <h2 id="story-open-heading" className={SECTION_TITLE_CLASS_NAME}>{t('The work still open')}</h2>
          <StoryNumbers requests={requests} />
        </section>
      </Req>
      <WhatItLearned />
      {/* A story written again (a live update) opens afresh, its newest entry open: keyed by when it was written. */}
      {entries.length > 0 && <ByDate key={`${story.writtenAtIso ?? story.writtenAt ?? ''}:${entries.length}`} story={story} entries={entries} />}
    </div>
  )
}
