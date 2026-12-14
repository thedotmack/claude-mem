import { interpolate, t, useI18n } from '@/lib/i18n'
import { useEffect, useState, type MouseEvent } from 'react'
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon } from 'lucide-react'
import { FEED_ASSET_AVAILABILITY_LABELS, FEED_ASSET_TYPE_LABELS } from '../../../../shared/work-feed'
import { CRITERION_LABELS } from '../../../../shared/delivery-inspection'
import { FeedSaveError, feedSaveFailure, useFeedPage, postFeed } from '@/live/use-feed-page'
import { feedHref, shortTime, type AssetRecord, type EntryRecord, type WorkDestination } from '@/live/work-feed-view'
import { FeedResults, ScopeDetails } from './feed-controls'
import { Sources, type SourceTarget } from './feed-evidence'
import { AssetContent, AssetOrigin } from './feed-asset-content'
import { Button } from './ui/button'

type Detail = NonNullable<EntryRecord['detail']>

function MentionList({id}: {id: string}) {
  const page = useFeedPage('entries', new URLSearchParams({asset: id}))
  return <section className="wf-section"><h2>{t('Mentioned in Feed')}</h2>
    <FeedResults page={page} empty={t('No saved updates mention this asset.')}>
      <ul className="wf-rows">{page.items.map(r => r.kind === 'feed-entry' && <li key={r.key}>
        <a className="wf-row" href={feedHref(new URL(window.location.href), 'feed', {id: r.key})}>{r.value.headline}<ChevronRightIcon size={16}/></a>
      </li>)}</ul>
    </FeedResults></section>
}
type SourceLinkClick = (event: MouseEvent<HTMLAnchorElement>) => void
function EntryContent({record, detail, onSourceLink}: {record: EntryRecord; detail: Detail; onSourceLink: SourceLinkClick}) {
  const {sources} = detail
  const e = record.value
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const reviewed = record.seenRevision === record.revision || saved
  const actionRef = e.continuation ?? e.ownerAction?.evidence[0]
  const continuation = sources.findIndex(s => JSON.stringify(s.ref) === JSON.stringify(actionRef))
  async function mark() {
    setSaving(true)
    setError('')
    try {
      const response = await postFeed('seen', {entryId: record.key, revision: record.revision})
      if (response.seenRevision !== record.revision) throw new FeedSaveError('Could not confirm the review.')
      setSaved(true)
    } catch (e) { setError(feedSaveFailure(e)) }
    finally { setSaving(false) }
  }
  return <>
    <p className="wf-body">{e.body}</p>
    {detail.originalAsk && <figure className="wf-quote"><blockquote>“{detail.originalAsk}”</blockquote>
      <figcaption><a href="#source-1" onClick={onSourceLink}>{t('Original request')}</a></figcaption></figure>}
    {e.ownerAction && <section id="action" className="wf-action"><h2>{t('Needs your review')}</h2><p>{e.ownerAction.text}</p>
      {detail.reviewCardId && <a className="wf-text-link" href={reviewHref(detail.reviewCardId)}>{t('Open in Review Stack')}</a>}
    </section>}
    <div className="wf-actions"><Button size="sm" busy={saving} busyLabel={t('Saving review…')} disabled={reviewed} onClick={mark}>
      <CheckIcon size={16}/>{t(reviewed ? 'Reviewed' : 'Mark reviewed')}</Button>
      {e.request.kind === 'group' && <a href={legacyHref('requests', JSON.stringify(['overall-request', e.request.key]))}>{t('Open request')}</a>}
      {continuation >= 0 && <a href={'#source-' + (continuation + 1)} onClick={onSourceLink}>{t('Open continuation')} <ChevronRightIcon size={14}/></a>}</div>
    {error && <p role="alert">{t(error)}</p>}
    {e.assetIds.length > 0 && <section className="wf-section"><h2>{t('Linked outputs')}</h2><ul className="wf-rows">{e.assetIds.map((id, i) => <li key={id}>
      <a className="wf-row" href={feedHref(new URL(window.location.href), 'library', {id})}>{e.assetIds.length > 1 ? interpolate(t('Open deliverable {number}'), {number: i + 1}) : t('Open deliverable')}<ChevronRightIcon size={16}/></a>
    </li>)}</ul></section>}
  </>
}
function AssetInfo({record, detail, version}: {record: AssetRecord; detail: Detail; version: string}) {
  const a = record.value
  return <>
    <section className="wf-section"><h2>{t('Viewing copy')}</h2>
      <p>{t(FEED_ASSET_AVAILABILITY_LABELS[a.availability])}{a.failureReason && ' · ' + a.failureReason}</p>
      {detail.contentHref && <AssetContent key={version + detail.contentHref} href={detail.contentHref} title={a.title}/>}
      {!detail.contentHref && a.availability === 'available' && <p>{t('The viewing copy is unavailable on this device.')}</p>}
      {detail.originHref && <AssetOrigin key={version + detail.originHref} href={detail.originHref}/>}
    </section>
    {detail.reviewCardId && <a className="wf-text-link" href={reviewHref(detail.reviewCardId)}>{t('Open in Review Stack')}</a>}
    {(a.inspection || a.requestBindingReason) && <section className="wf-section"><h2>{t('Request requirements')}</h2>
      {a.requestBindingReason && <p>{t(a.requestBindingReason)}</p>}
      {a.inspection?.deliveredToLibrary && <p>{t('Delivery to Library verified.')}</p>}
      {a.inspection && <ul className="wf-findings">{a.inspection.findings.map((finding, i) => <li key={i}><strong>{finding.criterion}</strong>
        <p>{t(CRITERION_LABELS[finding.result])} · {finding.evidence}</p></li>)}</ul>}
    </section>}
    <MentionList id={a.id}/>
  </>
}

function legacyHref(view: string, request?: string) {
  const url = new URL(window.location.href)
  for (const key of [...url.searchParams.keys()]) if (key.startsWith('wf') || key === 'entry' || key === 'asset') url.searchParams.delete(key)
  url.hash = ''
  url.searchParams.set('view', view)
  if (request) url.searchParams.set('request', request)
  return url.href
}

function reviewHref(id: string) {
  const url = new URL(legacyHref('review-stack'))
  url.searchParams.set('card', id)
  return url.href
}

function OpenDetail({record, destination, version, target, onSourceLink}: {
  record: EntryRecord | AssetRecord; destination: WorkDestination; version: string; target: SourceTarget | null; onSourceLink: SourceLinkClick
}) {
  const { locale } = useI18n()
  const detail = record.detail
  useEffect(() => {
    if (target?.hash && detail) document.getElementById(target.hash.slice(1))?.scrollIntoView({block: 'start'})
  }, [detail, target])
  if (!detail) return <p role="status">{t('This item’s details are unavailable.')}</p>
  const asset = record.kind === 'feed-asset' ? record.value : null
  const title = record.kind === 'feed-entry' ? record.value.headline : record.value.title
  const byline = record.kind === 'feed-entry' ? [record.value.authorId, ...record.value.scopes.projectIds, shortTime(record.value.createdAt, locale)]
    : [t(FEED_ASSET_TYPE_LABELS[record.value.assetType]), ...record.value.scopes.projectIds, shortTime(record.value.eventAt, locale)]
  return <div className="wf-detail-grid"><article className="wf-detail">
    <div className="wf-byline">{byline.filter(Boolean).join(' · ')}</div><h1>{title}</h1>
    {record.kind === 'feed-entry' ? <EntryContent key={version} record={record} detail={detail} onSourceLink={onSourceLink}/> : <AssetInfo record={record} detail={detail} version={version}/>}
  </article><aside className="wf-rail"><Sources key={version} sources={detail.sources} target={target} unverifiedRequest={!!asset?.requestBindingReason}/>
    <section className="wf-section"><h2>{t(asset ? 'Asset details' : 'Review details')}</h2><ScopeDetails scopes={record.value.scopes} destination={destination}/>
      {record.kind === 'feed-entry' && <dl className="wf-metadata">
        <div><dt>{t('Reviewed by')}</dt><dd>{detail.reviewer ?? t('No reviewer recorded')}</dd></div>
        {record.value.ownerAction?.approvalBy && <div><dt>{t('Approval requested from')}</dt><dd>{record.value.ownerAction.approvalBy}</dd></div>}
        <div><dt>{t('Visibility')}</dt><dd>{t('Accessible to your account')}</dd></div></dl>}
      {asset && <dl className="wf-metadata">{asset.producerId && <div><dt>{t('Creator')}</dt><dd>{asset.producerId}</dd></div>}
        {detail.reviewer && <div><dt>{t('Reviewed by')}</dt><dd>{detail.reviewer}</dd></div>}
        <div><dt>{t('Origin device')}</dt><dd>{asset.originDeviceId}</dd></div><div><dt>{t('Version')}</dt><dd>{asset.version}</dd></div></dl>}
    </section></aside></div>
}

/** Keep the exact selected record subscribed, including when a link opened it beyond the
 * first page. A removal/reset unmounts every previously opened source and blob. */
export function FeedDetail({destination, id}: {destination: WorkDestination; id: string}) {
  const page = useFeedPage(destination === 'feed' ? 'entries' : 'assets', new URLSearchParams({id}))
  const row = page.items.find(r => r.key === id)
  const [target, setTarget] = useState<SourceTarget | null>(null)
  useEffect(() => {
    if (!page.loaded) return
    // A numeric source link belongs to the first snapshot the reader opened.
    // Keep its binding here even when revocation or reset unmounts OpenDetail.
    const current = () => ({hash: window.location.hash, version: page.watermark})
    setTarget(previous => previous ?? current())
    const changed = () => setTarget(current())
    window.addEventListener('hashchange', changed)
    return () => window.removeEventListener('hashchange', changed)
  }, [page.loaded, page.watermark])
  const activateCurrentSource: SourceLinkClick = event => {
    if (event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return
    const hash = event.currentTarget.hash
    if (hash === window.location.hash) setTarget({hash, version: page.watermark})
  }
  return <><a className="wf-back" href={feedHref(new URL(window.location.href), destination)}><ArrowLeftIcon size={15}/>{t(destination === 'feed' ? 'Feed' : 'Library')}</a>
    {page.failed ? <p role="alert">{t('This item is unavailable.')} <Button size="sm" variant="outline" onClick={page.retry}>{t('Try again')}</Button></p>
      : !page.loaded ? <p role="status">{t('Opening saved work…')}</p>
      : row?.kind === 'feed-entry' || row?.kind === 'feed-asset' ? <OpenDetail key={row.key} record={row} destination={destination}
        version={page.watermark} target={target?.version === page.watermark ? target : null} onSourceLink={activateCurrentSource}/>
      : <p role="status">{t('This item is unavailable.')}</p>}
    {page.loaded && page.live === false && <p role="status">{t('Live updates disconnected')}</p>}
  </>
}
