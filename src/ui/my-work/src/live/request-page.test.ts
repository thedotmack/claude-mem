// What a request's own page shows (live/request-page.ts; design pass Phase 9): its doors and their order, what each door
// holds, its breadcrumb from where it sits (the sub focus card rule read from data), and the session its newest record
// names.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OTHER_FOCUS_AREA_ID, SAMPLE_REQUESTS, type FocusArea, type Request, type SubFocus } from '../data.ts'
import { REQUEST_PARTS, deliverablesOf, isRequestPart, latestUpdateSession, recordsMayBeCut, repositoryOf, requestDoors, requestPlacement, sessionOf, type RequestPart } from './request-page.ts'
import { conversationKey } from './conversation-continuation.ts'
import { TIME_NOT_RECORDED } from './to-work-model.ts'
import { SUB_FOCUS_MIN_CARDS, SUB_FOCUS_MIN_REQUESTS } from '../../../../services/work-view/sub-focus-rules.mjs'
import { REQUEST_RECORD_LIMIT } from '../../../../services/work-view/request-limits.mjs'

const request = (id: string, fields: Partial<Request> = {}): Request => ({ ...SAMPLE_REQUESTS[0], id, focusAreaId: 'fa', state: 'idle', closed: false, ...fields })
const subFocus = (id: string): SubFocus => ({ id, name: id.toUpperCase(), decidedBy: 'system' })
const area = (id: string, subFocuses: SubFocus[] = [], fields: Partial<FocusArea> = {}): FocusArea => ({
  id, name: id.toUpperCase(), goal: null, status: 'kept', ownerRank: 1, priorityRank: null, source: 'owner', mergedInto: null, evidence: null,
  timesAsked: null, latestAt: null, quotes: [], asks: [], subFocuses, ...fields,
})
const product = (kind: Request['workProduct'][number]['kind'], label: string): Request['workProduct'][number] => ({ kind, label })
const session = (id: string, title: string | null = null): Request['conversations'][number] => ({ tool: 'Claude Code', at: TIME_NOT_RECORDED, title, platform: 'claude', conversationSessionId: id })
/**
 * A door by its name, from the one list: the name is typed as a RequestPart, so a renamed door fails the typecheck, and
 * looked up, so a door taken out of the list fails here. The order below is then the plan's, by name (Phase 9 item 4:
 * Conversation, Records, Deliverables; a shipped request's Deliverables first), whatever order the list holds.
 */
const door = (name: RequestPart): RequestPart => {
  const part = REQUEST_PARTS.find((entry) => entry === name)
  if (!part) throw new Error(`No door ${name} in REQUEST_PARTS`)
  return part
}
const CONVERSATION = door('conversation')
const RECORDS = door('records')
const DELIVERABLES = door('deliverables')

describe('the doors', () => {
  it('a request with deliverables shows all three doors, Conversation first; a shipped one leads with Deliverables', () => {
    const made = [product('Doc', 'report'), product('Commit', 'abc1234')]
    assert.deepEqual(requestDoors({ state: 'working', workProduct: made }), [CONVERSATION, RECORDS, DELIVERABLES])
    assert.deepEqual(requestDoors({ state: 'idle', workProduct: made }), [CONVERSATION, RECORDS, DELIVERABLES])
    assert.deepEqual(requestDoors({ state: 'shipped', workProduct: made }), [DELIVERABLES, CONVERSATION, RECORDS])
  })

  it('a request that made nothing a person opens has no Deliverables door, shipped or not: its branches and commits are Records\'', () => {
    const history = [product('Branch', 'feature/cards'), product('Commit', 'abc1234')]
    for (const state of ['working', 'shipped'] as const) assert.deepEqual(requestDoors({ state, workProduct: history }), [CONVERSATION, RECORDS], state)
    assert.deepEqual(deliverablesOf({ workProduct: history }), [])
    assert.deepEqual(repositoryOf({ workProduct: history }), history)
  })

  it('splits what it made by the card\'s one rule: a kept copy of a commit is a deliverable, every other commit and branch history', () => {
    const kept = { ...product('Commit', 'kept'), deliverable: true }
    const made = [product('PR', 'the PR'), kept, product('Branch', 'b'), product('Commit', 'c')]
    assert.deepEqual(deliverablesOf({ workProduct: made }).map((entry) => entry.label), ['the PR', 'kept'])
    assert.deepEqual(repositoryOf({ workProduct: made }).map((entry) => entry.label), ['b', 'c'])
  })

  it('knows its doors by the one list, and nothing else', () => {
    for (const part of REQUEST_PARTS) assert.equal(isRequestPart(part), true, part)
    for (const value of [null, '', 'request', 'Records', 'session']) assert.equal(isRequestPart(value), false, String(value))
  })
})

describe('where a request sits', () => {
  const cardIds = Array.from({ length: SUB_FOCUS_MIN_CARDS }, (_, index) => `sf_${index}`)
  const viewer = area('viewer', [...cardIds, 'sf_small'].map(subFocus))
  const inCards = cardIds.flatMap((sub) => Array.from({ length: SUB_FOCUS_MIN_REQUESTS }, (_, index) => request(`${sub}-${index}`, { focusAreaId: 'viewer', subFocusId: sub })))
  const small = request('small-0', { focusAreaId: 'viewer', subFocusId: 'sf_small' })
  const requests = [...inCards, small]

  it('in an area that shows its sub focus as a card: Focus areas, the area, that sub focus', () => {
    assert.deepEqual(requestPlacement(inCards[0], [viewer], requests), { kind: 'area', area: viewer, subFocus: subFocus(cardIds[0]) })
  })

  it('a sub focus that is no card is no step: the area alone (the card rule read from data, not a number here)', () => {
    assert.deepEqual(requestPlacement(small, [viewer], requests), { kind: 'area', area: viewer, subFocus: null })
    // Fewer cards than the rule asks for: no sub focus is a card, so none is a step.
    const fewer = requests.filter((entry) => entry.subFocusId !== cardIds[0])
    assert.deepEqual(requestPlacement(fewer[0], [viewer], fewer), { kind: 'area', area: viewer, subFocus: null })
  })

  it('follows a merge to the live area, and says Other or not sorted yet where it sits in no area', () => {
    const merged = area('old', [], { mergedInto: 'viewer' })
    assert.deepEqual(requestPlacement(request('m', { focusAreaId: 'old' }), [viewer, merged], requests), { kind: 'area', area: viewer, subFocus: null })
    assert.deepEqual(requestPlacement(request('o', { focusAreaId: OTHER_FOCUS_AREA_ID }), [viewer], requests), { kind: 'other' })
    assert.deepEqual(requestPlacement(request('n', { focusAreaId: undefined }), [viewer], requests), { kind: 'not-sorted' })
    assert.deepEqual(requestPlacement(request('g', { focusAreaId: 'gone' }), [viewer], requests), { kind: 'not-sorted' })
  })
})

describe('the sessions', () => {
  const first = session('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', 'Sweep CS-2026-11-17')
  const second = session('1b2c3d4e-4e5f-4a6b-8c7d-9e0f1a2b3c4d')
  const named = (conversation: Request['conversations'][number]) => ({ platform: conversation.platform, conversationSessionId: conversation.conversationSessionId })

  it('names a session by its key among the request\'s own, and none by a key it does not list', () => {
    assert.equal(sessionOf({ conversations: [first, second] }, conversationKey(second)), second)
    assert.equal(sessionOf({ conversations: [first] }, conversationKey(second)), null)
    assert.equal(sessionOf({ conversations: [first] }, null), null)
  })

  it('leads with the session the newest record was written in, never by the list\'s order', () => {
    assert.equal(latestUpdateSession({ conversations: [first, second], latestRecordConversation: named(second) }), second)
    assert.equal(latestUpdateSession({ conversations: [first, second] }), null, 'the newest record names none')
    assert.equal(latestUpdateSession({ conversations: [first], latestRecordConversation: named(second) }), null, 'the newest record names one the request does not list')
  })
})

describe('the records', () => {
  const records = (count: number): Request['granular'] => Array.from({ length: count }, (_, index) => ({ kind: 'work', text: `Update ${index}`, at: '2:43 pm' }))

  it('may be cut short when the worker sent as many as it keeps, or the page lists that many (an older worker\'s detail says nothing)', () => {
    assert.equal(recordsMayBeCut({ granular: records(REQUEST_RECORD_LIMIT - 3), recordsAtLimit: true }), true, 'the mapper says so; some had no words to list')
    assert.equal(recordsMayBeCut({ granular: records(REQUEST_RECORD_LIMIT) }), true, 'an older worker\'s detail at the limit')
    assert.equal(recordsMayBeCut({ granular: records(REQUEST_RECORD_LIMIT - 1) }), false)
    assert.equal(recordsMayBeCut({ granular: [] }), false)
  })
})
