import { interpolate, t, useI18n } from '@/lib/i18n'
import { ArrowRightIcon, ChevronRightIcon, FileTextIcon, FilesIcon, MessagesSquareIcon, ShapesIcon } from 'lucide-react'
import { FEED_ASSET_AVAILABILITY_LABELS, FEED_ASSET_TYPE_LABELS } from '../../../../shared/work-feed'
import { FeedConnection, FeedHeading, FeedResults, Filters, scopeOptions } from '@/components/feed-controls'
import { FeedInstructions } from '@/components/feed-instructions'
import { FeedDetail } from '@/components/feed-detail'
import { useFeedPage, type ReadingFeedPage } from '@/live/use-feed-page'
import {
  collectionQuery, DIMENSIONS, evidenceLabel, feedHref, PERSPECTIVES, PERSPECTIVE_LABELS, perspectiveDimension,
  readFeedPlace, shortTime, type EntryRecord, type FeedFilters, type Perspective,
} from '@/live/work-feed-view'
import './work-feed.css'

export function EntryRows({rows}: {rows: EntryRecord[]}) {
  const { locale } = useI18n()
  const url = new URL(window.location.href)
  return <ul className="wf-rows">{rows.map(({key, revision, seenRevision, value: e}) => {
    const author = e.authorId ?? e.scopes.agentIds[0]
    return <li key={key}><a className="wf-row" href={feedHref(url, 'feed', {id: key})}>
      <span className="wf-avatar" aria-hidden="true">{author?.slice(0, 1).toUpperCase() || <MessagesSquareIcon size={15}/>}</span>
      <span className="wf-row-text"><strong>{e.headline}</strong><small>{[author, ...e.scopes.projectIds, seenRevision === revision ? t('Reviewed') : null].filter(Boolean).join(' · ')}</small></span>
      <time dateTime={new Date(e.createdAt).toISOString()}>{shortTime(e.createdAt, locale)}</time>
    </a></li>
  })}</ul>
}

function Updates({page, rows, title = t('Updates'), empty = t('No updates match this view.')}: {
  page: ReadingFeedPage; rows: EntryRecord[]; title?: string; empty?: string
}) {
  return <section className="wf-section"><h2>{title}</h2>
    <FeedResults page={page} empty={empty}><EntryRows rows={rows}/></FeedResults>
  </section>
}

function ForYou({filters, page, updates, rows}: {filters: FeedFilters; page: ReadingFeedPage; updates: ReadingFeedPage; rows: EntryRecord[]}) {
  const { locale } = useI18n()
  const lead = page.items.find(r => r.kind === 'feed-entry')
  const e = lead?.value
  const url = new URL(window.location.href)
  const sources = e ? [e.request, ...e.evidence, ...(e.ownerAction?.evidence ?? []), ...(e.continuation ? [e.continuation] : []),
    ...e.assetIds.map(key => ({kind: 'asset' as const, key}))] : []
  const uniqueSources = [...new Map(sources.map(ref => [JSON.stringify(ref), ref])).values()]
  if (page.loaded && updates.loaded && !lead && !rows.length && !page.previous && !updates.previous && !Object.values(filters).some(Boolean)) {
    return <section className="wf-section wf-empty"><h2>{t('Waiting for your first update')}</h2>
      <p>{t('Your next saved update will appear here.')}</p>
      <dl className="wf-metadata" aria-label={t('Feed connections')}>
        <div><dt>{t('For you')}</dt><dd><FeedConnection pages={[page]}/></dd></div>
        <div><dt>{t('Chronological updates')}</dt><dd><FeedConnection pages={[updates]}/></dd></div>
      </dl>
    </section>
  }
  const chronological = rows.filter(row => row.key !== lead?.key)
  return <><section className="wf-section" aria-label={t('For you')}>
    <h2>{t(e?.ownerAction ? 'Needs your review' : 'For you')}</h2>
    <FeedResults page={page} empty={t('No updates match these filters.')} ranked>
      {e && <div className="wf-feature-grid">
        <article className="wf-feature"><div className="wf-byline">{[e.authorId, e.scopes.projectIds.join(', '), shortTime(e.createdAt, locale)].filter(Boolean).join(' · ')}</div>
          <h3><a href={feedHref(url, 'feed', {id: e.id})}>{e.headline}</a></h3><p>{e.body}</p>
          <a className="wf-text-link" href={feedHref(url, 'feed', {id: e.id, hash: 'source-1'})}>{t('View original request')} <ChevronRightIcon size={14}/></a>
          {e.ownerAction && <div className="wf-attention">{e.ownerAction.text}</div>}
          <div className="wf-card-foot">
            <a href={feedHref(url, 'feed', {id: e.id, hash: 'sources'})}><FileTextIcon size={15}/>{interpolate(t(uniqueSources.length === 1 ? '{count} source' : '{count} sources'), {count: uniqueSources.length})}</a>
            <a className="wf-cta" href={feedHref(url, 'feed', {id: e.id, hash: e.ownerAction ? 'action' : ''})}>{t(e.ownerAction ? 'Review update' : 'Open update')} <ArrowRightIcon size={16}/></a>
          </div>
        </article>
        <aside className="wf-source-aside"><h3>{t('Sources')}</h3>
          {uniqueSources.slice(0, 3).map((ref, i) => <a key={i} href={feedHref(url, 'feed', {id: e.id, hash: 'source-' + (i + 1)})}>
            <FileTextIcon size={16}/>{t(evidenceLabel(ref))} <ChevronRightIcon size={14}/></a>)}
        </aside>
      </div>}
    </FeedResults>
  </section>
    {(!lead || chronological.length > 0 || updates.previous || updates.next || !updates.loaded) && <Updates page={updates} rows={chronological}/>}
  </>
}

type FeedListProps = {filters: FeedFilters} & (
  {perspective: 'for-you' | 'custom'; secondary: ReadingFeedPage} |
  {perspective: Exclude<Perspective, 'for-you' | 'custom'>; secondary?: never}
)

function FeedHeader({perspective, filters, pages}: {perspective: Perspective; filters: FeedFilters; pages: ReadingFeedPage[]}) {
  const url = new URL(window.location.href)
  return <>
    <FeedHeading title={t('Feed')} pages={pages}/>
    <nav className="wf-tabs" aria-label={t('Feed perspectives')}>{PERSPECTIVES.map(p => <a key={p} aria-current={perspective === p ? 'page' : undefined}
      href={feedHref(url, 'feed', {perspective: p, filters: {...filters, instruction: p === 'custom' ? filters.instruction : undefined}})}>{t(PERSPECTIVE_LABELS[p])}</a>)}</nav>
  </>
}

function FeedList({perspective, filters, secondary}: FeedListProps) {
  const dimension = perspectiveDimension[perspective]
  const query = collectionQuery(filters)
  if (dimension && !filters[dimension]) query.set('hasScope', DIMENSIONS[dimension].scope)
  const page = useFeedPage('entries', query)
  const rows = page.items.filter(r => r.kind === 'feed-entry')
  const scopes = rows.map(r => r.value.scopes)
  const url = new URL(window.location.href)
  return <>
    <FeedHeader perspective={perspective} filters={filters} pages={secondary ? [page, secondary] : [page]}/>
    {perspective === 'custom' && <FeedInstructions filters={filters} page={secondary}/>}
    <Filters destination="feed" filters={filters} scopes={scopes}/>
    {dimension && !filters[dimension] && rows.length > 0 && <section className="wf-section"><h2>{t(DIMENSIONS[dimension].choose)}</h2>
      <div className="wf-chips">{scopeOptions(scopes, dimension).map(id => <a key={id} href={feedHref(url, 'feed', {filters: {...filters, [dimension]: id}})}>{id}</a>)}</div>
    </section>}
    {perspective === 'for-you' ? <ForYou filters={filters} page={secondary} updates={page} rows={rows}/> :
      <Updates page={page} rows={rows}
        title={perspective === 'custom' ? t('Findings') : dimension && filters[dimension] ? interpolate(t('Updates · {scope}'), {scope: filters[dimension]}) : t('Updates')}
        empty={t(perspective === 'custom' ? 'No findings have been saved for this instruction.' : 'No updates match this view.')}/>}
  </>
}
function FeedWithSecondaryPage({perspective, filters}: {perspective: 'for-you' | 'custom'; filters: FeedFilters}) {
  const ranked = perspective === 'for-you'
  const query = ranked ? collectionQuery(filters) : new URLSearchParams()
  if (ranked) {
    query.set('order', 'for-you')
    query.set('limit', '1')
  }
  const secondary = useFeedPage(ranked ? 'entries' : 'definitions', query)
  if (perspective === 'custom' && !filters.instruction) return <>
    <FeedHeader perspective={perspective} filters={filters} pages={[secondary]}/>
    <FeedInstructions filters={filters} page={secondary}/>
  </>
  return <FeedList perspective={perspective} filters={filters} secondary={secondary}/>
}
export function FeedPage() {
  const url = new URL(window.location.href)
  const id = url.searchParams.get('entry')
  const {perspective, filters} = readFeedPlace(url)
  return <div className="wf-page">{id ? <FeedDetail key={id} destination="feed" id={id}/> :
    perspective === 'for-you' || perspective === 'custom' ? <FeedWithSecondaryPage filters={filters} perspective={perspective}/> :
    <FeedList filters={filters} perspective={perspective}/>}</div>
}

function LibraryList({filters}: {filters: FeedFilters}) {
  const { locale } = useI18n()
  const url = new URL(window.location.href)
  const page = useFeedPage('assets', collectionQuery(filters, true))
  const rows = page.items.filter(r => r.kind === 'feed-asset')
  return <><FeedHeading title={t('Library')} pages={[page]}/>
    <Filters destination="library" filters={filters} scopes={rows.map(r => r.value.scopes)} expanded/>
    <section className="wf-section"><h2>{t('Assets')}</h2>
      <FeedResults page={page} empty={t('No assets match this view.')}>
        <ul className="wf-rows">{rows.map(({value: a}) => <li key={a.id}><a className="wf-row" href={feedHref(url, 'library', {id: a.id})}>
          <span className="wf-file" aria-hidden="true">{a.assetType === 'image' ? <ShapesIcon size={19}/> : <FilesIcon size={19}/>}</span>
          <span className="wf-row-text"><strong>{a.title}</strong><small>{[t(FEED_ASSET_TYPE_LABELS[a.assetType]), ...a.scopes.projectIds, t(FEED_ASSET_AVAILABILITY_LABELS[a.availability])].join(' · ')}</small></span>
          <time dateTime={new Date(a.eventAt).toISOString()}>{shortTime(a.eventAt, locale)}</time>
        </a></li>)}</ul>
      </FeedResults>
    </section></>
}
export function LibraryPage() {
  const url = new URL(window.location.href)
  const id = url.searchParams.get('asset')
  return <div className="wf-page">{id ? <FeedDetail key={id} destination="library" id={id}/> : <LibraryList filters={readFeedPlace(url).filters}/>}</div>
}
