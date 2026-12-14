import { useId, type FormEvent, type ReactNode } from 'react'
import { SlidersHorizontalIcon } from 'lucide-react'
import { FEED_ASSET_TYPES, FEED_ASSET_TYPE_LABELS, type FeedScopes } from '../../../../shared/work-feed'
import type { ReadingFeedPage } from '@/live/use-feed-page'
import { DIMENSIONS, dimensions, feedHref, filterFields, type Dimension, type FeedFilters, type WorkDestination } from '@/live/work-feed-view'
import { Button } from './ui/button'

export function FeedConnection({page}: {page: ReadingFeedPage}) {
  return <span className="wf-status" role="status" data-live={page.live === true}>
    {page.failed ? 'Unavailable' : page.live === true ? 'Live' : page.live === false ? 'Live updates disconnected' : 'Connecting…'}
  </span>
}
export function FeedHeading({title, page}: {title: string; page?: ReadingFeedPage}) {
  return <header className="wf-heading"><h1>{title}</h1>{page && <FeedConnection page={page}/>}</header>
}
export function FeedResults({page, empty, children, ranked = false}: {page: ReadingFeedPage; empty: string; children: ReactNode; ranked?: boolean}) {
  if (page.failed) return <p role="alert" className="wf-notice">Could not read saved work. <Button size="sm" variant="outline" onClick={page.retry}>Try again</Button></p>
  if (!page.loaded) return <p role="status" className="wf-notice">Loading saved work…</p>
  return <>{page.items.length ? children : <p className="wf-notice">{empty}</p>}
    {(page.previous || page.next) && <nav className="wf-actions" aria-label={ranked ? 'Ranked updates' : 'Result pages'}>
      {page.previous && <Button size="sm" variant="outline" onClick={page.previous}>{ranked ? 'Previous priority' : 'Previous page'}</Button>}
      {page.next && <Button size="sm" variant="outline" onClick={page.next}>{ranked ? 'Next priority' : 'Next page'}</Button>}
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
    <summary><SlidersHorizontalIcon aria-hidden="true" size={16}/> Filters</summary>
    <form onSubmit={apply}>
      {dimensions.map(d => <label key={d}>{DIMENSIONS[d].label}
        <input name={d} list={id + d} defaultValue={filters[d]} placeholder={'Any ' + DIMENSIONS[d].label.toLowerCase()} maxLength={200} />
        <datalist id={id + d}>{scopeOptions(scopes, d).map(value => <option key={value} value={value}/>)}</datalist>
      </label>)}
      {destination === 'library' && <label>File type<select name="type" defaultValue={filters.type ?? ''}><option value="">Any type</option>
        {FEED_ASSET_TYPES.map(t => <option value={t} key={t}>{FEED_ASSET_TYPE_LABELS[t]}</option>)}</select></label>}
      <label>From<input type="date" name="since" defaultValue={filters.since}/></label>
      <label>Through<input type="date" name="until" defaultValue={filters.until}/></label>
      <div className="wf-actions"><Button size="sm">Apply filters</Button>
        {Object.values(filters).some(Boolean) && <a href={feedHref(url, destination, {filters: {instruction: filters.instruction}})}>Clear filters</a>}
      </div>
    </form>
  </details>
}
export function scopeOptions(scopes: FeedScopes[], dimension: Dimension) {
  return [...new Set(scopes.flatMap(scope => scope[DIMENSIONS[dimension].scope]))].sort()
}
export function ScopeDetails({scopes, destination}: {scopes: FeedScopes; destination: WorkDestination}) {
  const url = new URL(window.location.href)
  return <dl className="wf-metadata">
    {dimensions.map(d => scopes[DIMENSIONS[d].scope].length > 0 && <div key={d}><dt>{DIMENSIONS[d].label}</dt>
      <dd>{scopes[DIMENSIONS[d].scope].map(v => <a key={v} href={feedHref(url, destination, {filters: {[d]: v}})}>{v}</a>)}</dd></div>)}
  </dl>
}
