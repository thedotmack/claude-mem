import { t } from '@/lib/i18n'
import { useEffect, useState } from 'react'
import { Button } from './ui/button'
import { useFeedRead } from '@/live/use-feed-page'

/** Browser media elements cannot attach the account precondition. Read with authenticated
 * fetch, and retire the resulting blob as soon as the displayed grant or version changes. */
export function AssetContent({href, title}: {href: string; title: string}) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [content, setContent] = useState<{url: string; mime: string; name: string} | null>(null)
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    let blobUrl: string | undefined
    void (async () => {
      try {
        const res = await fetch(href, {signal: controller.signal, cache: 'no-store', credentials: 'same-origin'})
        if (!res.ok) throw new Error()
        const blob = await res.blob()
        if (controller.signal.aborted) return
        blobUrl = URL.createObjectURL(blob)
        const name = /filename="([^"]+)"/i.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? title
        setContent({url: blobUrl, mime: blob.type, name})
      } catch { if (!controller.signal.aborted) setFailed(true) }
    })()
    return () => { controller.abort(); if (blobUrl) URL.revokeObjectURL(blobUrl) }
  }, [href, open, title])
  return <div className="wf-media">
    {!open && <Button size="sm" onClick={() => setOpen(true)}>{t('Open viewing copy')}</Button>}
    {open && !failed && !content && <p role="status">{t('Opening viewing copy…')}</p>}
    {failed && <p role="alert">{t('The viewing copy is unavailable.')}</p>}
    {content && <>{content.mime === 'image/webp' && <img src={content.url} alt={title}/>}
      {content.mime === 'video/mp4' && <video src={content.url} controls aria-label={title}/>}
      {content.mime === 'audio/mp4' && <audio src={content.url} controls aria-label={title}/>}
      {content.mime === 'application/pdf' && <iframe sandbox="" src={content.url} title={title}/>}
      <a className="wf-text-link" href={content.url} download={content.name}>{t('Download viewing copy')}</a>
    </>}
  </div>
}
export function AssetOrigin({href}: {href: string}) {
  const [open, setOpen] = useState(false)
  const read = useFeedRead<{sourcePath?: string; publishedUrl?: string}>(open ? href : null)
  if (!open) return <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{t('Show original location')}</Button>
  if (!read) return <p role="status">{t('Reading original location…')}</p>
  if (read.value?.publishedUrl && /^https?:\/\//i.test(read.value.publishedUrl)) {
    return <a className="wf-text-link" href={read.value.publishedUrl} target="_blank" rel="noreferrer">{t('Open published original')}</a>
  }
  return read.value?.sourcePath ? <p>{t('On the source device')} <code>{read.value.sourcePath}</code></p> : <p>{t('Original location unavailable.')}</p>
}
