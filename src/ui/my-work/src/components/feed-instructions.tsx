import { t } from '@/lib/i18n'
import { useState, type FormEvent } from 'react'
import type { FeedScopes } from '../../../../shared/work-feed'
import { FeedSaveError, feedSaveFailure, useFeedPage, postFeed } from '@/live/use-feed-page'
import { DIMENSIONS, dimensions, feedHref, type DefinitionRecord, type FeedFilters } from '@/live/work-feed-view'
import { FeedResults } from './feed-controls'
import { Button } from './ui/button'

function InstructionForm({record, filters, close}: {record?: DefinitionRecord; filters: FeedFilters; close: () => void}) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [removing, setRemoving] = useState(false)
  async function remove() {
    if (!record) return
    setSaving(true)
    setError('')
    try {
      await postFeed('definitions', {id: record.key, revision: record.revision, editToken: record.editToken, remove: true})
      window.location.assign(feedHref(new URL(window.location.href), 'feed', {
        perspective: 'custom', filters: {...filters, instruction: undefined},
      }))
    } catch (e) { setError(feedSaveFailure(e)); setSaving(false) }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const scopes: FeedScopes = {projectIds: [], agentIds: [], personIds: [], focusIds: [], instructionIds: record?.value.scopes.instructionIds ?? []}
    for (const d of dimensions) scopes[DIMENSIONS[d].scope] = [...new Set(String(data.get(d)).split(',').map(v => v.trim()).filter(Boolean))]
    setSaving(true)
    setError('')
    try {
      const result = await postFeed('definitions', {instruction: String(data.get('instruction')).trim(), scopes,
        ...(record ? {id: record.key, revision: record.revision, editToken: record.editToken} : {})})
      if (!result.id) throw new FeedSaveError('Could not confirm the saved instruction.')
      window.location.assign(feedHref(new URL(window.location.href), 'feed', {
        perspective: 'custom', filters: {...filters, instruction: result.id},
      }))
    } catch (e) { setError(feedSaveFailure(e)); setSaving(false) }
  }
  return <form className="wf-editor" onSubmit={save}>
    <label>{t('Ongoing instruction')}<textarea name="instruction" required maxLength={2400} rows={3} defaultValue={record?.value.instruction}
      placeholder={t('What should future updates look for?')}/></label>
    <details><summary>{t('Limit to specific work')}</summary><p>{t('Separate multiple IDs with commas.')}</p>
      <div className="wf-fields">{dimensions.map(d => <label key={d}>{t(DIMENSIONS[d].label)}
        <input name={d} maxLength={12864} defaultValue={record?.value.scopes[DIMENSIONS[d].scope].join(', ') ?? filters[d] ?? ''}/></label>)}</div>
    </details>
    <div className="wf-actions"><Button size="sm" busy={saving} busyLabel={t('Saving…')}>{t('Save instruction')}</Button>
      <Button type="button" variant="outline" size="sm" onClick={close}>{t('Cancel')}</Button></div>
    {record && <div className="wf-actions">
      {removing ? <><span>{t('Delete this instruction?')}</span><Button type="button" size="sm" variant="destructive" busy={saving} onClick={remove}>{t('Confirm delete')}</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setRemoving(false)}>{t('Keep instruction')}</Button></>
        : <Button type="button" size="sm" variant="ghost" onClick={() => setRemoving(true)}>{t('Delete instruction')}</Button>}
    </div>}
    {error && <p role="alert">{t(error)}</p>}
  </form>
}
export function FeedInstructions({filters}: {filters: FeedFilters}) {
  const page = useFeedPage('definitions', new URLSearchParams())
  const [edit, setEdit] = useState<string | null>(null)
  return <section className="wf-section"><div className="wf-section-head"><h2>{t('Ongoing instructions')}</h2>
    <Button size="sm" variant="outline" onClick={() => setEdit('new')}>{t('New instruction')}</Button></div>
    {edit === 'new' && <InstructionForm filters={filters} close={() => setEdit(null)}/>}
    <FeedResults page={page} empty={t('No ongoing instructions yet.')}>
      {page.items.map(r => r.kind === 'feed-definition' && <article key={r.key} className="wf-definition">
        <a aria-current={filters.instruction === r.key ? 'true' : undefined} href={feedHref(new URL(window.location.href), 'feed', {
          perspective: 'custom', filters: {...filters, instruction: r.key},
        })}>{r.value.instruction}</a>
        <Button size="sm" variant="outline" type="button" onClick={() => setEdit(r.key)}>{t('Edit instruction')}</Button>
        {edit === r.key && <InstructionForm key={r.revision + (r.editToken ?? '')} record={r} filters={filters} close={() => setEdit(null)}/>}
      </article>)}
    </FeedResults>
  </section>
}
