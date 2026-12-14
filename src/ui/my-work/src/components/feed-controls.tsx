import { t } from '@/lib/i18n'
import { useId, type FormEvent, type ReactNode } from 'react'
import { SlidersHorizontalIcon } from 'lucide-react'
import { FEED_ASSET_TYPES, FEED_ASSET_TYPE_LABELS, type FeedScopes } from '../../../../shared/work-feed'
import type { ReadingFeedPage } from '@/live/use-feed-page'
import { DIMENSIONS, dimensions, feedHref, filterFields, readFeedPlace, type Dimension, type FeedFilters, type WorkDestination } from '@/live/work-feed-view'
import { Button } from './ui/button'

export function FeedConnection({pages}: {pages: ReadingFeedPage[]}) {
  const failed = pages.some(page => page.failed)
  const live = !failed && pages.every(page => page.live === true)
  return <span className="wf-status" role="status" data-live={live}>
    {t(failed ? 'Unavailable' : live ? 'Live' : pages.some(page => page.live === false) ? 'Live updates disconnected' : 'Connecting…')}
  </span>
}
export function FeedHeading({title, pages}: {title: string; pages: ReadingFeedPage[]}) {
  return <header className="wf-heading"><h1>{title}</h1><FeedConnection pages={pages}/></header>
}
export function FeedResults({page, empty, children, ranked = false}: {page: ReadingFeedPage; empty: string; children: ReactNode; ranked?: boolean}) {
  if (page.failed) return <p role="alert" className="wf-notice">{t('Could not read saved work.')} <Button size="sm" variant="outline" onClick={page.retry}>{t('Try again')}</Button></p>
  if (!page.loaded) return <p role="status" className="wf-notice">{t('Loading saved work…')}</p>
  return <>{page.items.length ? children : <p className="wf-notice">{empty}</p>}
    {(page.previous || page.next) && <nav className="wf-actions" aria-label={t(ranked ? 'Ranked updates' : 'Result pages')}>
      {page.previous && <Button size="sm" variant="outline" onClick={page.previous}>{t(ranked ? 'Previous priority' : 'Previous page')}</Button>}
      {page.next && <Button size="sm" variant="outline" onClick={page.next}>{t(ranked ? 'Next priority' : 'Next page')}</Button>}
    </nav>}
  </>
}
export function Filters({destination, filters, scopes, expanded}: {
  destination: WorkDestination; filters: FeedFilters; scopes: FeedScopes[]; expanded?: boolean
}) {
  const id = useId()
  const url = new URL(window.location.href)
  const apply = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const next: FeedFilters = {instruction: filters.instruction}
    for (const key of filterFields) {
      const value = String(data.get(key) ?? '').trim()
      if (value) next[key] = value
    }
    window.location.assign(feedHref(url, destination, {filters: next}))
  }
  return <details className="wf-filters" open={expanded || Object.values(filters).some(Boolean) || undefined}>
    <summary><SlidersHorizontalIcon aria-hidden="true" size={16}/> {t('Filters')}</summary>
    <form onSubmit={apply}>
      {dimensions.map(d => <label key={d}>{t(DIMENSIONS[d].label)}
        <input name={d} list={id + d} defaultValue={filters[d]} placeholder={t(DIMENSIONS[d].any)} maxLength={200} />
        <datalist id={id + d}>{scopeOptions(scopes, d).map(value => <option key={value} value={value}/>)}</datalist>
      </label>)}
      {destination === 'library' && <label>{t('File type')}<select name="type" defaultValue={filters.type ?? ''}><option value="">{t('Any type')}</option>
        {FEED_ASSET_TYPES.map(type => <option value={type} key={type}>{t(FEED_ASSET_TYPE_LABELS[type])}</option>)}</select></label>}
      <label>{t('From')}<input type="date" name="since" defaultValue={filters.since}/></label>
      <label>{t('Through')}<input type="date" name="until" defaultValue={filters.until}/></label>
      <div className="wf-actions"><Button size="sm">{t('Apply filters')}</Button>
        {Object.values(filters).some(Boolean) && <a href={feedHref(url, destination, {filters: {instruction: filters.instruction}})}>{t('Clear filters')}</a>}
      </div>
    </form>
  </details>
}
export function scopeOptions(scopes: FeedScopes[], dimension: Dimension) {
  return [...new Set(scopes.flatMap(scope => scope[DIMENSIONS[dimension].scope]))].sort()
}
export function ScopeDetails({scopes, destination}: {scopes: FeedScopes; destination: WorkDestination}) {
  const url = new URL(window.location.href)
  const {filters} = readFeedPlace(url)
  return <dl className="wf-metadata">
    {dimensions.map(d => scopes[DIMENSIONS[d].scope].length > 0 && <div key={d}><dt>{t(DIMENSIONS[d].label)}</dt>
      <dd>{scopes[DIMENSIONS[d].scope].map(v => <a key={v} href={feedHref(url, destination, {filters: {...filters, [d]: v}})}>{v}</a>)}</dd></div>)}
  </dl>
}
