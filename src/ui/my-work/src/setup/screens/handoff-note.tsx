import { useRef, useState, type FormEvent } from 'react'
import { interpolate, useI18n } from '@/lib/i18n'
import { PRIMARY_TRIAL_CLIENTS } from '@/live/cloud-trial-clients'
import { jsonTextBytes, noteTextMaxBytes } from '../setup-search'
import { toSetupFailure, type SetupFailure, type SetupSource } from '../setup-data'
import type { MemoryBranch } from '../setup-flow'
import { CopyText, SetupButton, SetupError } from './shared'

/** A search term, never a credential. Local observation ids need not match the ids on a second device. */
function handoffKey() {
  return 'cmem' + Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function HandoffNote({ branch, save, saving, setSaving }: {
  branch: MemoryBranch; save: NonNullable<SetupSource['saveHandoff']>; saving: boolean; setSaving: (saving: boolean) => void
}) {
  const { t } = useI18n()
  const [project, setProject] = useState('')
  const [text, setText] = useState('')
  const [savedKey, setSavedKey] = useState('')
  const [failure, setFailure] = useState<SetupFailure | null>(null)
  const pending = useRef(false)
  // Keep an unchanged retry identical if the worker wrote the note but its reply was lost.
  const [key, setKey] = useState(handoffKey)
  const title = `Handoff ${key}`
  const tooLong = jsonTextBytes(text) > noteTextMaxBytes({ title, project })
  const edit = () => {
    if (failure) { setKey(handoffKey()); setFailure(null) }
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending.current || savedKey || tooLong || !project.trim() || !text.trim()) return
    pending.current = true
    setSaving(true)
    setFailure(null)
    try {
      await save({ project: project.trim(), title, text: text.trim() })
      setSavedKey(key)
    } catch (error) { setFailure(toSetupFailure(error)) }
    finally { pending.current = false; setSaving(false) }
  }

  return (
    <details className="panel workspace-handoff">
      <summary>{t('Save a handoff note')}</summary>
      {savedKey ? <>
        <p role="status">{t('Saved on this computer.')} {branch === 'go'
          ? interpolate(t('Copy the prompt, then choose “{finish}” to finish setup. After sync, paste it in another agent connected to the same Claude-Mem account. Check the answer against your note.'), { finish: t('Open My Work') })
          : t('Paste this prompt in another agent connected to Claude-Mem on this computer. Check its answer against your note.')}</p>
        <CopyText className="connection-copy" statusClassName="connection-status"
          text={interpolate(t('Search Claude-Mem across projects for {key}. Quote the decision and next action from that note and cite its source. If you can’t find it, say so.'), { key: savedKey })}
          label={t('Copy prompt')} copiedStatus={t('Prompt copied')} notCopiedStatus={t('Select and copy the prompt above.')} />
        {branch === 'go' && <div className="handoff-agents">
          {PRIMARY_TRIAL_CLIENTS.map(client => client.open && <a key={client.id} href={client.open} target="_blank" rel="noopener noreferrer">
            {interpolate(t('Open {toolName}'), { toolName: client.name })}
          </a>)}
        </div>}
      </> : (
        <form onSubmit={submit}>
          <label>{t('Project name')}
            <input required autoComplete="off" readOnly={saving} value={project} onChange={event => { edit(); setProject(event.target.value) }} />
          </label>
          <label>{t('What did you decide, and what’s next?')}
            <textarea required rows={3} readOnly={saving} value={text} onChange={event => { edit(); setText(event.target.value) }} />
          </label>
          <p>{t('Saves on this computer. Any enabled sync or export settings also apply.')}</p>
          {tooLong && <p role="alert">{t('Shorten the project name or note before saving.')}</p>}
          <SetupButton type="submit" look="outline" busy={saving} busyLabel={t('Saving…')} disabled={tooLong || !text.trim() || !project.trim()}>{t('Save')}</SetupButton>
          {failure && <SetupError title={t('Couldn’t save the note.')} failure={failure} />}
        </form>
      )}
    </details>
  )
}
