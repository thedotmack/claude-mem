import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Panel } from '@/components/panel'
import { interpolate, useI18n } from '@/lib/i18n'
import type { FolderCatalog } from '../../../../shared/team-folder-catalog.ts'

export function TeamFolderEditor({ team, catalog, onSaved }: {
  team: { id: string; name: string }; catalog: FolderCatalog; onSaved: () => void
}) {
  const { t } = useI18n()
  const [rows, setRows] = useState(() => catalog.folders.map(f => ({ ...f, terms: f.terms.join(', ') })))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    setSaving(true)
    setError('')
    try {
      const folders = rows.map(r => ({ ...r, terms: r.terms.split(',').map(s => s.trim()).filter(Boolean) }))
      const response = await fetch('/api/teambrain/folders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teamId: team.id, catalog: { revision: catalog.revision, folders } }),
      })
      if (response.status === 400) throw new Error(t('Choose unique names and up to 20 phrases per folder. Use 1 to 64 characters each.'))
      if (response.status === 409) throw new Error(t('Someone else changed these folders. Reload before editing again.'))
      if (!response.ok) throw new Error(t('Could not confirm the change. Reload and check your team permissions.'))
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSaving(false)
    }
  }

  return (
    <Panel title={interpolate(t('Folders for {team}'), { team: team.name })}>
      <p className="mb-4 text-sm text-muted-foreground">
        {t('Folder names and matching phrases guide new team notes. Renaming keeps the same folder. Removing a folder stops new matches without deleting notes.')}
      </p>
      <fieldset disabled={saving} className="flex flex-col gap-4">
        {rows.map((row, index) => {
          const update = (change: Partial<typeof row>) => setRows(rows.map(r => r === row ? { ...row, ...change } : r))
          return (
            <div key={row.id} className="grid items-end gap-3 border-b pb-4 sm:grid-cols-[1fr_2fr_auto]">
              <Label className="grid gap-2">{t('Folder name')}
                <Input value={row.name} maxLength={64} onChange={e => update({ name: e.target.value })} />
              </Label>
              <Label className="grid gap-2">{t('Matching phrases, separated by commas')}
                <Input value={row.terms} onChange={e => update({ terms: e.target.value })} />
              </Label>
              <Button variant="ghost" disabled={rows.length === 1} aria-label={t('Remove') + ' ' + row.name}
                onClick={() => setRows(rows.filter((_, i) => i !== index))}>{t('Remove')}</Button>
            </div>
          )
        })}
        <div className="flex flex-wrap justify-between gap-3">
          <Button variant="outline" disabled={rows.length >= 24}
            onClick={() => setRows([...rows, { id: crypto.randomUUID().replaceAll('-', ''), name: '', terms: '' }])}>
            {t('Add folder')}
          </Button>
          <Button disabled={rows.some(row => !row.name.trim())} onClick={save}>
            {saving ? t('Saving…') : t('Save team folders')}
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
      </fieldset>
    </Panel>
  )
}
