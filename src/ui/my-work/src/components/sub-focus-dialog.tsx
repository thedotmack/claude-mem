// The owner's three sub focus edits (design pass Phase 2's, drawn in Phase 8): rename a sub focus, merge it into another
// sub focus of its area, and move a request into another sub focus of its area or out of every one. One dialog, sharing
// the area dialog's save parts (components/focus-changes.tsx useDialogSave, DialogSaveFooter): Save says what it saves
// beside Cancel, waits with a line saying for what, a failed save says so in plain words with the reason under Details
// and the dialog stays open, and closing with changed words asks first. Every save goes through POST
// /api/work-view/focus (the store's applyFocusChange); the change bar on the area's pages, and only there, then shows it.
import { useId, useState } from 'react'
import { interpolate, useI18n } from '@/lib/i18n'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FieldCount, FieldHelperText, Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { requestCountWords } from '@/components/bits'
import { requestTitle, type FocusArea, type FocusChange, type Request, type SubFocus } from '@/data'
import { subFocusTargets, type AreaRequests } from '@/live/area-page'
import { DialogSaveFooter, MAX_AREA_NAME_CHARS, saveOnEnter, useDialogSave, useResetWhenOpenedFor, type FocusChanges } from './focus-changes'

/** Which edit the dialog is open for: a sub focus to rename or merge, or a request to move. */
export type SubFocusEdit =
  | { kind: 'rename'; area: FocusArea; subFocus: SubFocus }
  | { kind: 'merge'; area: FocusArea; subFocus: SubFocus }
  | { kind: 'move'; area: FocusArea; request: Request }

/** The Select's value for "in no sub focus" (null in the change); no sub focus id is this, the worker's are `sf_…`. */
const NO_SUB_FOCUS = 'none'

/**
 * `areaRequests`: the area's requests as its page shows them (live/area-page.ts), for each target's open count and
 * the cards' sub focuses first.
 */
export function SubFocusEditDialog({ edit, areaRequests, changes, onClose, onSaved }: {
  edit: SubFocusEdit | null; areaRequests: AreaRequests; changes: FocusChanges; onClose: () => void; onSaved?: (change: FocusChange) => void
}) {
  const { t } = useI18n()
  const [text, setText] = useState('')
  const [choice, setChoice] = useState('')
  const fieldId = useId()
  const helperId = useId()
  const dialog = useDialogSave(changes, onClose)
  useResetWhenOpenedFor(edit, (opened) => {
    setText(opened?.kind === 'rename' ? opened.subFocus.name : '')
    setChoice('')
  })
  if (!edit) return null
  // Merge: every other live sub focus of the area. Move: every one but the request's own, and "none" unless it is in none.
  // Each says how many open requests it holds here, the cards' first: the rest have no card, their requests under More.
  const targets = edit.kind === 'rename' ? [] : subFocusTargets(edit.area, areaRequests, edit.kind === 'merge' ? edit.subFocus.id : edit.request.subFocusId)
  const change: FocusChange = edit.kind === 'rename' ? { action: 'rename-sub-focus', subFocusId: edit.subFocus.id, name: text }
    : edit.kind === 'merge' ? { action: 'merge-sub-focus', subFocusId: edit.subFocus.id, intoSubFocusId: choice }
      : { action: 'move-to-sub-focus', requestId: edit.request.id, subFocusId: choice === NO_SUB_FOCUS ? null : choice }
  // What Save waits for, said on screen beside it (G16); null when there is something to save. The same name again would
  // save nothing new and make the sub focus the owner's, so no refresh could rename or merge it again (quality finding 4).
  const waitsFor = edit.kind === 'rename'
    ? (!text.trim() ? t('Save waits for a name.') : text.trim() === edit.subFocus.name ? t('Save waits for a new name.') : null)
    : choice ? null : edit.kind === 'merge' ? t('Save waits until you choose the sub focus to merge it into.') : t('Save waits until you choose where it goes.')
  // Shown on this area's pages only: a sub focus edit means nothing on another area's page or on a request's page.
  const submit = () => dialog.submit(change, waitsFor, { onlyHere: true, onSaved })
  const title = edit.kind === 'rename' ? interpolate(t('Rename “{name}”'), { name: edit.subFocus.name })
    : edit.kind === 'merge' ? interpolate(t('Merge “{name}” into…'), { name: edit.subFocus.name })
      : interpolate(t('Move “{title}” to another sub focus'), { title: requestTitle(edit.request, t) })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) dialog.close() }}>
      <DialogContent hasUnsavedText={edit.kind === 'rename' && text !== edit.subFocus.name}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {edit.kind === 'rename' ? interpolate(t('The subject its requests share inside “{area}”. A refresh never renames it after you do.'), { area: edit.area.name })
              : edit.kind === 'merge' ? interpolate(t('Its requests join the sub focus you choose, inside “{area}”. This can’t be undone here.'), { area: edit.area.name })
                : interpolate(t('It stays in “{area}”. A refresh never moves it back.'), { area: edit.area.name })}
          </DialogDescription>
        </DialogHeader>
        {edit.kind === 'rename' ? (
          <div className="space-y-2">
            <Label htmlFor={fieldId}>{t('Name')}</Label>
            <Input id={fieldId} value={text} maxLength={MAX_AREA_NAME_CHARS} aria-describedby={helperId} onChange={(event) => setText(event.target.value)} onKeyDown={saveOnEnter(() => void submit())} />
            {/* The limit is the worker's (WorkViewRoutes focusBody `name`), so the count is real. */}
            <div className="flex items-start justify-between gap-3">
              <FieldHelperText id={helperId}>{t('Shown on its card and over its requests.')}</FieldHelperText>
              <FieldCount count={text.length} limit={MAX_AREA_NAME_CHARS} className="shrink-0" />
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <Label htmlFor={fieldId}>{edit.kind === 'merge' ? t('Merge into') : t('Move to')}</Label>
            <Select value={choice} onValueChange={setChoice}>
              <SelectTrigger id={fieldId} className="w-full"><SelectValue placeholder={t('Choose a sub focus')} /></SelectTrigger>
              <SelectContent>
                {targets.map(({ subFocus, open }) => (
                  <SelectItem key={subFocus.id} value={subFocus.id} data-sub-focus-target={subFocus.id}>
                    {subFocus.name}<span className="text-muted-foreground"> · {requestCountWords(open, t)}</span>
                  </SelectItem>
                ))}
                {edit.kind === 'move' && edit.request.subFocusId && <SelectItem value={NO_SUB_FOCUS} data-sub-focus-target={NO_SUB_FOCUS}>{interpolate(t('No sub focus (More in {area})'), { area: edit.area.name })}</SelectItem>}
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogSaveFooter failure={dialog.failure} waitsFor={waitsFor} saving={changes.saving} onSave={() => void submit()}
          label={edit.kind === 'rename' ? t('Save name') : edit.kind === 'merge' ? t('Merge') : t('Move')} />
      </DialogContent>
    </Dialog>
  )
}
