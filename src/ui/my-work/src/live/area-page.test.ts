// What a focus area's page shows (live/area-page.ts; design pass Phase 8): the card rule read from data, the request a
// card names, More, which address details apply, and what Copy prompt copies.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OTHER_FOCUS_AREA_ID, SAMPLE_REQUESTS, type FocusArea, type Request, type SubFocus } from '../data.ts'
import { AREA_TABS, MORE_IN_AREA, areaRequests, areaShown, areaSubId, askWords, leadRequest, requestsAt, subFocusTargets } from './area-page.ts'
import { SUB_FOCUS_MIN_CARDS, SUB_FOCUS_MIN_REQUESTS } from '../../../../services/work-view/sub-focus-rules.mjs'

const request = (id: string, fields: Partial<Request> = {}): Request => ({ ...SAMPLE_REQUESTS[0], id, focusAreaId: 'fa', state: 'idle', closed: false, startedAtIso: '2026-10-01T10:00:00Z', ...fields })
const subFocus = (id: string): SubFocus => ({ id, name: id.toUpperCase(), decidedBy: 'system' })
const area = (subFocuses: SubFocus[]): FocusArea => ({
  id: 'fa', name: 'Area', goal: null, status: 'kept', ownerRank: 1, priorityRank: null, source: 'owner', mergedInto: null, evidence: null,
  timesAsked: null, latestAt: null, quotes: [], asks: [], subFocuses,
})
/** `count` open requests in each named sub focus (`none`: ungrouped), ids `<sub>-<n>`. */
const members = (counts: Record<string, number>) => Object.entries(counts).flatMap(([sub, count]) =>
  Array.from({ length: count }, (_, index) => request(`${sub}-${index}`, sub === 'none' ? {} : { subFocusId: sub })))
/** Enough open requests for a card (SUB_FOCUS_MIN_REQUESTS, the rule's own number), in each of `subs`. */
const cardSized = (...subs: string[]) => Object.fromEntries(subs.map((sub) => [sub, SUB_FOCUS_MIN_REQUESTS]))
/** The ids `members` gives `sub`'s first `count` requests. */
const idsIn = (sub: string, count: number = SUB_FOCUS_MIN_REQUESTS) => Array.from({ length: count }, (_, index) => `${sub}-${index}`)

describe('the card rule, read from data', () => {
  it('opens into cards only with SUB_FOCUS_MIN_CARDS sub focuses that each hold SUB_FOCUS_MIN_REQUESTS open requests', () => {
    const ids = Array.from({ length: SUB_FOCUS_MIN_CARDS }, (_, index) => `sf_${index}`)
    const enough = areaRequests(area(ids.map(subFocus)), members(Object.fromEntries(ids.map((id) => [id, SUB_FOCUS_MIN_REQUESTS]))))
    assert.deepEqual(enough.cards.map((card) => card.subFocus.id), ids)
    // One sub focus short of a card: no cards at all, and the area opens to its list.
    const short = areaRequests(area(ids.map(subFocus)), members({ ...Object.fromEntries(ids.map((id) => [id, SUB_FOCUS_MIN_REQUESTS])), [ids[0]]: SUB_FOCUS_MIN_REQUESTS - 1 }))
    assert.deepEqual([short.cards, short.more], [[], []])
  })

  it('counts open members only: a sub focus that reaches a card\'s size only with a closed request is no card, and its open ones are in More', () => {
    const shown = areaRequests(area([subFocus('sf_a'), subFocus('sf_b'), subFocus('sf_c')]), [
      ...members({ ...cardSized('sf_a', 'sf_b'), none: 1, sf_c: SUB_FOCUS_MIN_REQUESTS - 1 }),
      request('c-closed', { subFocusId: 'sf_c', closed: true }),
    ])
    assert.deepEqual(shown.cards.map((card) => card.subFocus.id), ['sf_a', 'sf_b'])
    assert.deepEqual(shown.more.map((entry) => entry.id).sort(), [...idsIn('sf_c', SUB_FOCUS_MIN_REQUESTS - 1), 'none-0'].sort())
    assert.deepEqual(shown.closed.map((entry) => entry.id), ['c-closed'])
    // Every open request appears once across the cards and More; the counts add up to All.
    const listed = [...shown.cards.flatMap((card) => card.members), ...shown.more].map((entry) => entry.id)
    assert.equal(new Set(listed).size, listed.length)
    assert.equal(listed.length, shown.open.length)
  })

  it('a served sub focus that names no shown request is no card; a request naming a sub focus the area does not list is in More', () => {
    const shown = areaRequests(area([subFocus('sf_a'), subFocus('sf_b'), subFocus('sf_empty')]), [...members(cardSized('sf_a', 'sf_b')), request('stray', { subFocusId: 'sf_gone' })])
    assert.deepEqual(shown.cards.map((card) => card.subFocus.id), ['sf_a', 'sf_b'])
    assert.deepEqual(shown.more.map((entry) => entry.id), ['stray'])
  })

  it('Other has no sub focuses, so it never opens into cards', () => {
    const shown = areaRequests(null, members({ sf_a: 3, sf_b: 3 }))
    assert.deepEqual([shown.cards, shown.more, shown.open.length], [[], [], 6])
  })
})

describe('each card', () => {
  it('names the working request, else the one started most recently, and counts what works and what needs you', () => {
    const older = request('older', { state: 'working', startedAtIso: '2026-09-01T00:00:00Z' })
    const newer = request('newer', { state: 'idle', startedAtIso: '2026-11-01T00:00:00Z' })
    assert.equal(leadRequest([newer, older]).id, 'older')
    assert.equal(leadRequest([newer, request('mid', { startedAtIso: '2026-10-01T00:00:00Z' })]).id, 'newer')
    // a1 to a3 and, should a card need more, idle ones besides.
    const shown = areaRequests(area([subFocus('sf_a'), subFocus('sf_b')]), [
      request('a1', { subFocusId: 'sf_a', state: 'working' }), request('a2', { subFocusId: 'sf_a', state: 'your-move' }),
      request('a3', { subFocusId: 'sf_a', state: 'needs-check' }), ...members({ sf_a: Math.max(0, SUB_FOCUS_MIN_REQUESTS - 3) }), ...members(cardSized('sf_b')),
    ])
    assert.deepEqual(shown.cards.map(({ working, needYou, lead }) => [working, needYou, lead.id]), [[1, 2, 'a1'], [0, 0, 'sf_b-0']])
  })
})

describe('a list on the page', () => {
  const shown = areaRequests(area([subFocus('sf_a'), subFocus('sf_b')]), [...members({ ...cardSized('sf_a', 'sf_b'), none: 1 }), request('a-closed', { subFocusId: 'sf_a', closed: true }), request('loose-closed', { closed: true })])
  it('holds the place\'s open requests, or its closed ones when asked', () => {
    const [first] = shown.cards
    assert.deepEqual(requestsAt(shown, { kind: 'sub', card: first }, false).map((entry) => entry.id), idsIn('sf_a'))
    assert.deepEqual(requestsAt(shown, { kind: 'sub', card: first }, true).map((entry) => entry.id), ['a-closed'])
    assert.deepEqual(requestsAt(shown, { kind: 'more' }, false).map((entry) => entry.id), ['none-0'])
    assert.deepEqual(requestsAt(shown, { kind: 'more' }, true).map((entry) => entry.id), ['loose-closed'])
    assert.equal(requestsAt(shown, { kind: 'area' }, false).length, 2 * SUB_FOCUS_MIN_REQUESTS + 1)
  })
})

describe('where a merge or a move can go', () => {
  it('every other sub focus of the area with its open count, the cards\' first, then the rest in the worker\'s order', () => {
    // The worker's order puts a small sub focus (no card) first; the dialog lists the cards before it.
    const subFocuses = [subFocus('sf_small'), subFocus('sf_a'), subFocus('sf_empty'), subFocus('sf_b')]
    const shown = areaRequests(area(subFocuses), [...members({ ...cardSized('sf_a', 'sf_b'), sf_small: SUB_FOCUS_MIN_REQUESTS - 1 }), request('a-closed', { subFocusId: 'sf_a', closed: true })])
    const targets = (exclude: string | null) => subFocusTargets(area(subFocuses), shown, exclude).map(({ subFocus: { id }, open }) => [id, open])
    assert.deepEqual(targets(null), [['sf_a', SUB_FOCUS_MIN_REQUESTS], ['sf_b', SUB_FOCUS_MIN_REQUESTS], ['sf_small', SUB_FOCUS_MIN_REQUESTS - 1], ['sf_empty', 0]])
    assert.deepEqual(targets('sf_a').map(([id]) => id), ['sf_b', 'sf_small', 'sf_empty'])
  })
})

describe('the address\'s details, as the page reads them', () => {
  const areas = [area([subFocus('sf_a'), subFocus('sf_b'), subFocus('sf_small')])]
  const requests = [...members({ ...cardSized('sf_a', 'sf_b'), sf_small: SUB_FOCUS_MIN_REQUESTS - 1 })]
  const [tab] = AREA_TABS
  it('a card\'s sub focus and More open; a sub focus that is no card, an unknown one or an empty More opens the area', () => {
    assert.equal(areaSubId(areaShown('fa', areas, requests, null, 'sf_a').sub), 'sf_a')
    assert.equal(areaShown('fa', areas, requests, null, MORE_IN_AREA).sub, MORE_IN_AREA)
    for (const sub of ['sf_small', 'sf_unknown', '']) assert.equal(areaShown('fa', areas, requests, null, sub).sub, null, sub)
    assert.equal(areaShown('fa', areas, members(cardSized('sf_a', 'sf_b')), null, MORE_IN_AREA).sub, null, 'More with nothing in it')
  })
  it('the All requests tab only on an area with cards, and never beside a sub focus', () => {
    assert.equal(areaShown('fa', areas, requests, tab, null).tab, tab)
    assert.equal(areaShown('fa', areas, requests, tab, 'sf_a').tab, null)
    assert.equal(areaShown('fa', areas, members(cardSized('sf_a')), tab, null).tab, null, 'an area that opens to its list')
    assert.deepEqual([areaShown(OTHER_FOCUS_AREA_ID, areas, [request('o', { focusAreaId: OTHER_FOCUS_AREA_ID })], tab, MORE_IN_AREA).tab, areaShown(OTHER_FOCUS_AREA_ID, areas, [], tab, MORE_IN_AREA).sub], [null, null])
  })
  it('a list shows (so its status, closed choice and words apply) on a sub focus page, More, All requests, an area with no cards and Other; not beside the cards or on an empty area', () => {
    const list = (focusAreaId: string, shownRequests: Request[], tabAsked: typeof tab | null, sub: string | null) => areaShown(focusAreaId, areas, shownRequests, tabAsked, sub).list
    assert.equal(list('fa', requests, null, null), false, 'the cards')
    assert.equal(list('fa', requests, tab, null), true, 'All requests')
    assert.equal(list('fa', requests, null, 'sf_a'), true, 'a sub focus page')
    assert.equal(list('fa', requests, null, MORE_IN_AREA), true, 'More')
    assert.equal(list('fa', members(cardSized('sf_a')), null, null), true, 'an area with no cards')
    assert.equal(list('fa', [], null, null), false, 'an empty area')
    assert.equal(list('fa', [request('gone', { closed: true })], null, null), true, 'an area of closed requests only')
    assert.equal(list(OTHER_FOCUS_AREA_ID, [], null, null), true, 'Other, even with nothing in it')
  })
})

describe('Copy prompt', () => {
  it('copies the ask\'s newest quote, else its title, never a quote typed earlier', () => {
    assert.equal(askWords({ title: 'Title', quotes: [{ at: '10-16 09:00', quote: 'older words' }, { at: '10-17 06:40', quote: 'newest words ' }] }), 'newest words')
    assert.equal(askWords({ title: 'Title', quotes: [] }), 'Title')
  })
})
