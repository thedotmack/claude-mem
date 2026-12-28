import { useRef, useState, type FormEvent } from 'react'
import { interpolate, useI18n } from '@/lib/i18n'
import { PRIMARY_TRIAL_CLIENTS, withSearchFirst } from '@/live/cloud-trial-clients'
import type { MemorySaveRefusalReason } from '../../../../../shared/memory-save-refusal.ts'
import { isAbsoluteFilesystemPath } from '../../../../../shared/project-path.ts'
import { jsonTextBytes, noteTextMaxBytes, PROJECT_MAX_UTF8_BYTES } from '../../../../../shared/setup-note-limits.ts'
import { toSetupFailure, type SetupFailure, type SetupSource } from '../setup-data'
import type { MemoryBranch } from '../setup-flow'
import { CopyText, SetupButton, SetupError } from './shared'

const utf8 = new TextEncoder()
const NOTE_REFUSAL: Record<MemorySaveRefusalReason, string> = {
  project_excluded: 'This project is excluded. You can finish setup without saving a note.',
}

/** A search term, never a credential. Local observation ids need not match the ids on a second device. */
function handoffKey() {
  return 'cmem' + Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('')
}

// Owned by SetupPage for this visit only. Going back to check tools must not lose a draft,
// change an unchanged retry's lookup term, or invite a second write after a successful save.
export function useHandoffDraft() {
  const [draft, setDraft] = useState(() => ({
    project: '', text: '', key: handoffKey(), savedKey: '', failure: null as SetupFailure | null, open: false,
  }))
  return { draft, setDraft }
}

export function HandoffNote({ branch, save, saving, setSaving, handoff }: {
  branch: MemoryBranch; save: NonNullable<SetupSource['saveHandoff']>; saving: boolean; setSaving: (saving: boolean) => void
  handoff: ReturnType<typeof useHandoffDraft>
}) {
  const { t } = useI18n()
  const { draft: { project, text, savedKey, failure, open, key }, setDraft } = handoff
  const pending = useRef(false)
  const title = `Handoff ${key}`
  const projectName = project.trim()
  // Only the worker knows the saved identity of a checkout. Send the full path for exclusions,
  // and let it check the resolved name against both budgets before writing.
  const identity = isAbsoluteFilesystemPath(projectName) ? '' : projectName
  const projectBytes = utf8.encode(identity).length
  const projectTooLong = projectBytes > PROJECT_MAX_UTF8_BYTES
  const tooLong = projectTooLong || jsonTextBytes(text) > noteTextMaxBytes({ title, project: identity })
  const edit = (change: { project: string } | { text: string }) => {
    const nextKey = failure ? handoffKey() : key
    setDraft(current => ({ ...current, ...change, key: nextKey, failure: null }))
  }
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (pending.current || savedKey || tooLong || !projectName || !text.trim()) return
    pending.current = true
    setSaving(true)
    setDraft(current => ({ ...current, failure: null }))
    try {
      await save({ project: projectName, title, text: text.trim() })
      setDraft(current => ({ ...current, project: '', text: '', savedKey: key }))
    } catch (error) { setDraft(current => ({ ...current, failure: toSetupFailure(error) })) }
    finally { pending.current = false; setSaving(false) }
  }

  return (
    <details className="panel workspace-handoff" open={open} onToggle={event => {
      const expanded = event.currentTarget.open
      setDraft(current => current.open === expanded ? current : { ...current, open: expanded })
    }}>
      <summary>{t('Save a handoff note')}</summary>
      {savedKey ? <>
        <p role="status">{t('Saved on this computer.')} {branch === 'go'
          ? interpolate(t('Copy the prompt, then choose “{finish}” to finish setup. After sync, paste it in another agent connected to the same Claude-Mem account. Check the answer against your note.'), { finish: t('Open My Work') })
          : t('Paste this prompt in another agent connected to Claude-Mem on this computer. Check its answer against your note.')}</p>
        <CopyText className="connection-copy" statusClassName="connection-status"
          text={withSearchFirst(interpolate(t('Search Claude-Mem across projects for {key}. Quote the decision and next action from that note and cite its source. If you can’t find it, say so.'), { key: savedKey }), t)}
          label={t('Copy prompt')} copiedStatus={t('Prompt copied')} notCopiedStatus={t('Select and copy the prompt above.')} />
        {branch === 'go' && <div className="handoff-agents">
          {PRIMARY_TRIAL_CLIENTS.map(client => client.open && <a key={client.id} href={client.open} target="_blank" rel="noopener noreferrer">
            {interpolate(t('Open {toolName}'), { toolName: client.name })}
          </a>)}
        </div>}
      </> : (
        <form onSubmit={submit}>
          <label>{t('Project name')}
            <input required autoComplete="off" aria-invalid={projectTooLong || undefined} readOnly={saving} value={project} onChange={event => edit({ project: event.target.value })} />
          </label>
          <label>{t('What did you decide, and what’s next?')}
            <textarea required rows={3} readOnly={saving} value={text} onChange={event => edit({ text: event.target.value })} />
          </label>
          <p>{t('Saves on this computer. Any enabled sync or export settings also apply.')}</p>
          {tooLong && <p role="alert">
            {t('Shorten the project name or note before saving.')}
            {projectTooLong && <> {t('Project name')} · {projectBytes} / {PROJECT_MAX_UTF8_BYTES} B (UTF-8)</>}
          </p>}
          <SetupButton type="submit" look="outline" busy={saving} busyLabel={t('Saving…')} disabled={tooLong || !text.trim() || !projectName}>{t('Save')}</SetupButton>
          {failure && <SetupError title={t('Couldn’t save the note.')} failure={failure}
            check={failure.noteRefusal && t(NOTE_REFUSAL[failure.noteRefusal])} />}
        </form>
      )}
    </details>
  )
}
