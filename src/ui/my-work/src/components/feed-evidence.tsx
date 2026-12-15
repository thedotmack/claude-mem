import { t } from '@/lib/i18n'
import { useEffect, useState } from 'react'
import { ChevronRightIcon, FileTextIcon } from 'lucide-react'
import type { FeedEvidenceRef } from '../../../../shared/work-feed'
import { evidenceLabel, feedHref } from '@/live/work-feed-view'
import { useFeedRead } from '@/live/use-feed-page'

export interface FeedSource {ref: FeedEvidenceRef; href: string}
export interface SourceTarget {hash: string; version: string}
interface Evidence {value: unknown}

function textField(value: unknown, keys: string[]) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return ''
  for (const key of keys) {
    const v = (value as Record<string, unknown>)[key]
    if (typeof v === 'string' && v.trim()) return v
  }
  return ''
}

function SourceContent({source}: {source: FeedSource}) {
  const result = useFeedRead<Evidence>(source.href)
  if (!result) return <p role="status">{t('Reading source…')}</p>
  if (result.failed) return <p role="alert">{t('This source is unavailable.')}</p>
  const value = result.value?.value
  const title = textField(value, ['title', 'custom_title', 'criterion', 'task'])
  const body = textField(value, ['prompt_text', 'narrative', 'summary', 'completed', 'user_prompt', 'request', 'what', 'text', 'evidence'])
  return <div className="wf-evidence-content">{title && <strong>{title}</strong>}{body && <p>{body}</p>}
    <details open={!title && !body || undefined}><summary>{t('Recorded fields')}</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>
  </div>
}
export function Sources({sources, target, unverifiedRequest}: {sources: FeedSource[]; target: SourceTarget | null; unverifiedRequest?: boolean}) {
  return <section id="sources" className="wf-sources"><h2>{t('Sources')} <small>{sources.length}</small></h2>
    {sources.length === 0 && <p>{t('No linked sources.')}</p>}
    {sources.map((source, n) => <SourceRow key={source.href} source={source} n={n + 1} target={target}
      label={unverifiedRequest && source.ref.kind === 'prompt' ? 'Prompt' : evidenceLabel(source.ref)}/>)}
  </section>
}
function SourceRow({source, n, target, label}: {source: FeedSource; n: number; target: SourceTarget | null; label: string}) {
  const id = 'source-' + n
  const targeted = target?.hash === '#' + id
  const [open, setOpen] = useState(targeted)
  useEffect(() => { if (targeted) setOpen(true) }, [target, targeted])
  return <div className="wf-source" id={id}><a href={'#' + id} onClick={e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    if (window.location.hash === '#' + id) { e.preventDefault(); setOpen(v => !v) } else setOpen(true)
  }} aria-expanded={open}><FileTextIcon size={16} aria-hidden="true"/>{t(label)}<ChevronRightIcon size={14} aria-hidden="true"/></a>
    {open && (source.ref.kind === 'asset'
      ? <a className="wf-text-link" href={feedHref(new URL(window.location.href), 'library', {id: source.ref.key})}>{t('Open deliverable in Library')}</a>
      : <SourceContent source={source}/>)}
  </div>
}
