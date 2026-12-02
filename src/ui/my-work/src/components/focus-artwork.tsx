import type { FocusArea } from '@/data'
import workspace from '@/assets/focus/workspace.webp'
import sync from '@/assets/focus/sync.webp'
import knowledge from '@/assets/focus/knowledge.webp'
import collaboration from '@/assets/focus/collaboration.webp'
import metrics from '@/assets/focus/metrics.webp'
import storytelling from '@/assets/focus/storytelling.webp'
import momentum from '@/assets/focus/momentum.webp'
import wellbeing from '@/assets/focus/wellbeing.webp'
import { useI18n } from '@/lib/i18n'
import './focus-artwork.css'

/**
 * An area's bundled concept illustration (the home page's and Focus areas' cards draw it in a box of their own). A
 * render or refresh never makes a paid image-generation request.
 */
export function focusArtworkFor(area: FocusArea) {
  const bySubject = (subject: string) => {
    if (/wellbeing|wellness|routine|health/.test(subject)) return wellbeing
    if (/metric|analytic|dashboard|cost|billing|pricing|budget/.test(subject)) return metrics
    if (/deck|slide|video|storyboard|presentation|promo/.test(subject)) return storytelling
    if (/release|launch|onboard|open loops|cleanup/.test(subject)) return momentum
    if (/sync|device|cloud/.test(subject)) return sync
    if (/search|knowledge|memory|research|learn|context/.test(subject)) return knowledge
    if (/agent|team|collaborat|behavio[u]?r|community|harness|skill/.test(subject)) return collaboration
    return null
  }
  return bySubject(area.name.toLowerCase()) ?? bySubject((area.goal ?? '').toLowerCase()) ?? workspace
}

/**
 * The illustration itself, decorative (the area's name always sits beside it): its own pixel size, loaded when near the
 * screen unless `priority`, and hidden if the file fails, so a broken image never shows. Setup's Reveal rows draw it in a
 * small tile with no caption.
 */
export function FocusArtworkImage({ area, priority = false }: { area: FocusArea; priority?: boolean }) {
  return <img src={focusArtworkFor(area)} alt="" width={1000} height={667} loading={priority ? 'eager' : 'lazy'} decoding="async" onError={(event) => { event.currentTarget.hidden = true }} />
}

export function FocusArtwork({ area, priority = false }: { area: FocusArea; priority?: boolean }) {
  const { t } = useI18n()
  return <figure className="focus-artwork">
    <FocusArtworkImage area={area} priority={priority} />
    <figcaption>{t('Concept illustration')}</figcaption>
  </figure>
}
