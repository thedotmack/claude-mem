// The pure part of the fingerprint-guarded check, from claude-mem v15.0.1 plugin/ui/work-view/app.js:125-138
// (`saveReview`) and the worker's POST /api/work-view/review (WorkViewRoutes.ts:132-152). The fetch lives in
// local-source.ts; this reads the worker's answer.
import type { WorkModel } from './work-data-source.ts'

/** A durable local receipt; queued means replication still has work to do. */
export interface SaveReceipt { scope: 'local' | 'shared'; state: 'saved' | 'queued' | 'unchanged'; localMaterialization?: 'pending' }

export function readSaveReceipt(body: unknown): SaveReceipt | undefined {
  const save = (body as { save?: Partial<SaveReceipt> } | null)?.save
  return save && ['local', 'shared'].includes(save.scope ?? '') && ['saved', 'queued', 'unchanged'].includes(save.state ?? '')
    ? { scope: save.scope!, state: save.state!, ...(save.localMaterialization === 'pending' ? { localMaterialization: 'pending' } : {}) } : undefined
}

/**
 * What the review POST answered. Anything else throws: a failed save is never silent. `serverMessage`: the worker's own
 * reason, or null when it gave none; the request page words each outcome itself and folds this under Details (G17).
 */
export type ReviewResponse =
  | { kind: 'saved'; snapshot: unknown; save?: SaveReceipt }
  /** 409: the fingerprint is stale, or the request is not reported complete. The latest model tells which. */
  | { kind: 'conflict'; serverMessage: string | null; snapshot?: unknown }
  /** 503: the worker can't read local work or its review storage right now. */
  | { kind: 'unavailable'; serverMessage: string | null }

/** What the person is told after pressing Check or Undo. */
export type ReviewResult =
  | { outcome: 'saved'; model: WorkModel; save?: SaveReceipt }
  /** The version on screen is not the latest one; the latest is shown now and nothing was saved. */
  | { outcome: 'changed-while-reading'; model: WorkModel; serverMessage: string | null }
  /** The latest version was refused as it is (409 "not reported complete"); nothing was saved. */
  | { outcome: 'refused'; serverMessage: string | null; model: WorkModel }
  | { outcome: 'unavailable'; serverMessage: string | null }

export const CHANGED_WHILE_READING_MESSAGE = 'This work changed while you were reading. Review the latest version before checking.'
export const CHECKED_LOCALLY_MESSAGE = 'Checked locally.'
export const CHECK_UNDONE_MESSAGE = 'Check undone. The result is ready to review.'

const serverErrorText = (body: unknown): string | null => {
  const error = (body as { error?: unknown } | null)?.error
  return typeof error === 'string' && error.trim() ? error.trim() : null
}

/** Maps the worker's status and JSON body. 200, 409 and 503 are answers; every other status throws with its error text. */
export function readReviewResponse(status: number, body: unknown): ReviewResponse {
  if (status === 200) {
    if (!body || typeof body !== 'object') throw new Error('The local review was saved, but the worker sent no work snapshot back. Reload to see it.')
    const save = readSaveReceipt(body)
    return { kind: 'saved', snapshot: body, ...(save ? { save } : {}) }
  }
  if (status === 409) {
    const conflict = body as { overview?: unknown; snapshot?: unknown } | null
    const snapshot = conflict?.overview ?? conflict?.snapshot
    return { kind: 'conflict', serverMessage: serverErrorText(body), ...(snapshot ? { snapshot } : {}) }
  }
  if (status === 503) return { kind: 'unavailable', serverMessage: serverErrorText(body) }
  throw new Error(`The local review could not be saved (${status}): ${serverErrorText(body) ?? 'the worker gave no reason'}`)
}

/**
 * A 409 means one of two things on the worker. When the latest version still has the fingerprint that was sent,
 * nothing changed: the worker refused this version as it is (not reported complete). Otherwise the work changed
 * (or left the loaded work) while it was being read.
 */
export function conflictReason(expectedFingerprint: string, latestFingerprint: string | undefined): 'changed-while-reading' | 'refused' {
  return latestFingerprint === expectedFingerprint ? 'refused' : 'changed-while-reading'
}
