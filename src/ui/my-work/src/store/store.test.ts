// The one My Work store: live reads and saves that can't overwrite newer work, the URL as the place, saved
// display preferences, and one save at a time with receipts for the version saved.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SaveRefusedError, type FocusChange } from '../data.ts'
import { focusChangeVersion } from '../../../../shared/focus-change-version.ts'
import type { OwnerRule } from '../data-rules.ts'
import type { ConnectionStatus } from '../live/connection-status.ts'
import { sampleSource } from '../live/sample-source.ts'
import { SAMPLE_SUB_FOCUS_OF_REQUEST } from '../data-sub-focuses.ts'
import type { UsageReport } from '../live/usage.ts'
import type { RuleSaveResult, WorkDataSource, WorkModel } from '../live/work-data-source.ts'
import { createBoundStore } from './create-store.ts'
import { OLDEST_MIGRATED_PREFERENCES_VERSION, PREFERENCES_STORAGE_KEY, PREFERENCES_VERSION } from './preferences.ts'
import { THEME_CHOICE_STORAGE_KEY } from '../lib/theme.ts'
import { activePlace, NO_PAGE_DETAILS, readRoute, REQUESTS_GROUPINGS, themeChoiceInUse, writeRoute } from './slices/view-slice.ts'
import { CARD_GROUPS } from '../live/card-groups.ts'
import { FOCUS_AREA_ORDERS } from '../live/focus-overview.ts'
import { MONTH_ORDERS } from '../live/past-focus.ts'
import { AREA_TABS, MORE_IN_AREA, areaShown } from '../live/area-page.ts'
import { REQUEST_PARTS, type RequestPart } from '../live/request-page.ts'
import { OPENING_RULES_TAB, RULES_TABS } from '../live/rules-page.ts'
import { conversationKey } from '../live/conversation-continuation.ts'
import { NOT_SORTED_AREA, requestsAreaChoices } from '../live/requests-areas.ts'
import { OTHER_FOCUS_AREA_ID } from '../data.ts'
import type { FocusChangeRecord, StoreEnvironment } from './store-types.ts'
import { FIND_WORK_PLACE, MY_WORK_PLACES, OTHER_WORK_PLACES } from '../../../app-places.ts'
import { WORK_VIEW_SECTIONS } from '../../../../shared/work-view-pages.ts'

/**
 * A request's door by its name, from the one list (live/request-page.ts REQUEST_PARTS): typed, so a renamed door fails
 * the typecheck, and looked up, so one taken out of the list fails here. Never typed bare, nor taken by its place.
 */
const requestPart = (name: RequestPart): RequestPart => {
  const part = REQUEST_PARTS.find((entry) => entry === name)
  if (!part) throw new Error(`No door ${name} in REQUEST_PARTS`)
  return part
}
const CONVERSATION = requestPart('conversation')
const RECORDS = requestPart('records')

const SAMPLE_MODEL = await sampleSource.loadWorkModel()
/**
 * The sample as a local source would send it, each request in the sub focus the generator placed it in
 * (data-sub-focuses.ts): the sample's requests are shared, mutable fixtures, and a test file run before this one in the
 * same process may have moved one.
 */
const LOCAL_MODEL: WorkModel = {
  ...SAMPLE_MODEL, sourceKind: 'local',
  requests: SAMPLE_MODEL.requests.map(({ subFocusId: _moved, ...request }) => SAMPLE_SUB_FOCUS_OF_REQUEST[request.id] ? { ...request, subFocusId: SAMPLE_SUB_FOCUS_OF_REQUEST[request.id] } : request),
}
const withRequests = (count: number): WorkModel => ({ ...LOCAL_MODEL, requests: LOCAL_MODEL.requests.slice(0, count) })
/** The sample Viewer area's first sub focus card, as the area page shows it (live/area-page.ts). */
const VIEWER_CARD = areaShown('fa-viewer', LOCAL_MODEL.focusAreas, LOCAL_MODEL.requests, null, null).requests.cards[0].subFocus.id

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/** A source whose reads and saves answer when the test says so, with its live feed in the test's hands. */
function fakeSource(overrides: Partial<WorkDataSource> = {}) {
  const feed = { onModel: (_model: WorkModel) => {}, onConnection: (_connection: ConnectionStatus) => {}, stopped: false }
  const reads: ReturnType<typeof deferred<WorkModel>>[] = []
  const source: WorkDataSource = {
    sourceKind: 'local',
    loadWorkModel: () => { const read = deferred<WorkModel>(); reads.push(read); return read.promise },
    subscribeToLiveUpdates: (onModel, onConnection) => { feed.onModel = onModel; feed.onConnection = onConnection; return () => { feed.stopped = true } },
    setRequestChecked: () => Promise.reject(new Error('not used')),
    saveRuleChange: () => Promise.reject(new Error('not used')),
    saveFocusChange: () => Promise.reject(new Error('not used')),
    markAgentFinished: () => Promise.reject(new Error('not used')),
    loadRulesInClaudeCode: () => Promise.reject(new Error('not used')),
    refreshWork: () => Promise.resolve({ state: 'idle' }),
    ...overrides,
  }
  return { source, feed, reads }
}

function memoryStorage(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial))
  return { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value) }, removeItem: (key: string) => { items.delete(key) }, items }
}

/** `scrolledTo`: where the person left the entry the store opens on (a reload of it), as the browser keeps it. */
function testStore(options: { href?: string; storage?: ReturnType<typeof memoryStorage>; scrolledTo?: number } = {}) {
  let href = options.href ?? 'http://localhost/'
  const urls: { href: string; replace: boolean }[] = []
  const usage: UsageReport[] = []
  const scrolls = { toTop: 0 }
  // Where the history entry now shown was left scrolled (the browser keeps it by entry, store/index.ts).
  let savedScrollY: number | null = options.scrolledTo ?? null
  const environment: StoreEnvironment = {
    href: () => href,
    writeUrl: (url, replace) => { href = url.href; urls.push({ href: url.href, replace }) },
    storage: options.storage ?? memoryStorage(),
    reportsUsage: true,
    sendUsage: (report) => { if (report) usage.push(report) },
    scrollToTop: () => { scrolls.toTop++ },
    savedScrollY: () => savedScrollY,
  }
  const store = createBoundStore(environment)
  /** Back or Forward to `next`, an entry the person left scrolled to `scrolledTo` (null: no position was saved). */
  const back = (next: string, scrolledTo: number | null = null) => { href = next; savedScrollY = scrolledTo; store.getState().showUrl() }
  return { store, urls, usage, scrolls, back, setHref: (next: string) => { href = next } }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('reading work', () => {
  it('forwards clicked review and suggestion versions with their durable receipts', async () => {
    const { store } = testStore()
    const calls: unknown[][] = []
    const receipt = { scope: 'shared' as const, state: 'queued' as const }
    const { source } = fakeSource({
      setRequestChecked: async (...args) => { calls.push(args); return { outcome: 'saved', model: LOCAL_MODEL, save: receipt } },
      answerRequestSuggestion: async (...args) => { calls.push(args); return { model: LOCAL_MODEL, save: receipt } },
    })
    const stop = store.getState().startWorkSource(source)
    const result = await store.getState().setRequestChecked('request-a', true, 'evidence', null)
    assert.deepEqual(calls[0], ['request-a', 'evidence', true, null])
    assert.deepEqual(result.outcome === 'saved' && result.save, receipt)
    const suggestion = { conversationKey: 'c', requestId: 'r', requestTitle: 'Related', evidence: 'Same work', expectedSuggestionHash: 'read-hash' }
    assert.deepEqual((await store.getState().answerRequestSuggestion(suggestion, 'not-this')).save, receipt)
    assert.deepEqual(calls[1], [suggestion, 'not-this'])
    stop()
  })

  it('loads only compact request detail and keeps the full-source compatibility path', async () => {
    const { store } = testStore()
    const full = LOCAL_MODEL.requests[0]
    const compact = { ...full, detailLoaded: false, detailRevision: 'recorded-version' }
    const controller = new AbortController()
    const calls: unknown[][] = []
    const { source } = fakeSource({ loadRequestDetail: async (...args) => { calls.push(args); return full } })
    const stop = store.getState().startWorkSource(source)
    assert.equal(await store.getState().loadRequestDetail(full), full)
    assert.equal(calls.length, 0)
    assert.equal(await store.getState().loadRequestDetail(compact, { signal: controller.signal }), full)
    assert.deepEqual(calls, [[full.id, 'recorded-version', { signal: controller.signal }]])
    stop()
  })

  it('announces the first request arriving after a loaded empty model', () => {
    const { store } = testStore()
    const { source, feed } = fakeSource()
    const stop = store.getState().startWorkSource(source)
    try {
      feed.onModel({ ...LOCAL_MODEL, requests: [] })
      const request = { ...LOCAL_MODEL.requests[0], closed: false }
      feed.onModel({ ...LOCAL_MODEL, requests: [request] })
      assert.deepEqual([...store.getState().work.freshlyUpdatedIds], [request.id])
      assert.equal(store.getState().work.latestChange?.kind, 'new')
    } finally { stop() }
  })

  it('drops the latest change once its request is no longer in the model', async () => {
    const { store } = testStore()
    const { source, feed } = fakeSource()
    store.getState().startWorkSource(source)
    feed.onModel(withRequests(1))
    feed.onModel(withRequests(2))
    const added = LOCAL_MODEL.requests[1].id
    assert.equal(store.getState().work.latestChange?.requestId, added)
    // The new request is folded away (say, grouped into an overall request) and nothing else changes.
    feed.onModel(withRequests(1))
    assert.equal(store.getState().work.latestChange, null)
  })

  it('starts a manual refresh through the active source', async () => {
    const { store } = testStore()
    let refreshes = 0
    const { source } = fakeSource({ refreshWork: async () => { refreshes++; return { state: 'running' } } })
    store.getState().startWorkSource(source)
    assert.deepEqual(await store.getState().refreshWork(), { state: 'running' })
    assert.equal(refreshes, 1)
  })

  it('hands a conversation row the active source only when it can continue a conversation from this page', () => {
    const { store } = testStore()
    const { source } = fakeSource({
      loadConversationContinuation: () => Promise.reject(new Error('not used')),
      continueConversation: () => Promise.reject(new Error('not used')),
      stopConversationContinuation: () => Promise.reject(new Error('not used')),
      subscribeToConversationContinuations: () => () => {},
    })
    const stopLocal = store.getState().startWorkSource(source)
    assert.equal(store.getState().conversationContinuationSource(), source)
    stopLocal()
    const stopSample = store.getState().startWorkSource(sampleSource)
    assert.equal(store.getState().conversationContinuationSource(), null, 'sample data cannot run a CLI on this computer')
    stopSample()
  })

  it('shows the first read, and a live model that arrived during the read wins over it', async () => {
    const { store } = testStore()
    const { source, feed, reads } = fakeSource()
    store.getState().startWorkSource(source)
    assert.equal(store.getState().work.load.state, 'loading')
    feed.onModel(withRequests(2))
    reads[0].resolve(withRequests(1))
    await settle()
    const load = store.getState().work.load
    assert.equal(load.state === 'loaded' && load.model.requests.length, 2)
  })

  it('says why a first read failed, and Retry reads again', async () => {
    const { store } = testStore()
    const { source, reads } = fakeSource()
    store.getState().startWorkSource(source)
    reads[0].reject(new Error('worker down'))
    await settle()
    assert.deepEqual(store.getState().work.load, { state: 'failed', error: 'worker down' })
    const retry = store.getState().retryWorkRead()
    assert.equal(store.getState().work.load.state, 'loading')
    reads[1].resolve(withRequests(1))
    await retry
    assert.equal(store.getState().work.load.state, 'loaded')
  })

  it('Try again answers whether the read worked, and a failed one keeps the shown work', async () => {
    const { store } = testStore()
    const { source, reads } = fakeSource()
    store.getState().startWorkSource(source)
    reads[0].resolve(withRequests(2))
    await settle()
    const failing = store.getState().retryWorkRead()
    reads[1].reject(new Error('worker busy'))
    assert.deepEqual(await failing, { read: false, error: 'worker busy' })
    const load = store.getState().work.load
    assert.equal(load.state === 'loaded' && load.model.requests.length, 2)
    const working = store.getState().retryWorkRead()
    reads[2].resolve(withRequests(3))
    assert.deepEqual(await working, { read: true })
  })

  it('a stopped source can no longer change the screen', async () => {
    const { store } = testStore()
    const { source, feed, reads } = fakeSource()
    const stop = store.getState().startWorkSource(source)
    stop()
    assert.equal(feed.stopped, true)
    feed.onModel(withRequests(1))
    reads[0].resolve(withRequests(1))
    await settle()
    assert.equal(store.getState().work.load.state, 'loading')
  })

  it('a heartbeat that changes nothing does not touch the state', async () => {
    const { store } = testStore()
    const { source, feed } = fakeSource()
    store.getState().startWorkSource(source)
    feed.onModel(LOCAL_MODEL)
    const before = store.getState()
    feed.onConnection({ ...LOCAL_MODEL.connection })
    assert.equal(store.getState(), before)
    feed.onConnection({ ...LOCAL_MODEL.connection, label: 'Reconnecting' })
    assert.equal(store.getState().work.connection?.label, 'Reconnecting')
    assert.equal(store.getState().work.load, before.work.load)
  })
  it('updates sync-only evidence without replacing the loaded work', () => {
    const { store } = testStore()
    const { source, feed } = fakeSource()
    const stop = store.getState().startWorkSource(source)
    feed.onModel(LOCAL_MODEL)
    const loaded = store.getState().work.load
    feed.onConnection({ ...LOCAL_MODEL.connection, sync: {
      state: 'offline', label: 'Cloud sync unavailable', detail: 'Download failed.', tone: 'warning', isCurrent: false,
    } })
    assert.equal(store.getState().work.connection?.sync?.state, 'offline')
    assert.equal(store.getState().work.load, loaded)
    stop()
  })
  it('shows a pending-upload count that changed while every other sync field stayed the same', () => {
    const { store } = testStore()
    const { source, feed } = fakeSource()
    const stop = store.getState().startWorkSource(source)
    feed.onModel(LOCAL_MODEL)
    const sync = {
      state: 'catching-up', label: 'Catching up', detail: 'Sending saved memories.', tone: 'warning', isCurrent: false,
    } as const
    feed.onConnection({ ...LOCAL_MODEL.connection, sync: { ...sync, pendingUpload: 2 } })
    feed.onConnection({ ...LOCAL_MODEL.connection, sync: { ...sync, pendingUpload: 1 } })
    assert.equal(store.getState().work.connection?.sync?.pendingUpload, 1)
    stop()
  })
})

describe('saving work', () => {
  const ruleSaveSource = (saves: ReturnType<typeof deferred<RuleSaveResult>>[]) => fakeSource({
    saveRuleChange: () => { const save = deferred<RuleSaveResult>(); saves.push(save); return save.promise },
  })

  it('shows what the save answered when nothing newer arrived meanwhile', async () => {
    const { store } = testStore()
    const saves: ReturnType<typeof deferred<RuleSaveResult>>[] = []
    const { source, feed } = ruleSaveSource(saves)
    store.getState().startWorkSource(source)
    feed.onModel(withRequests(1))
    const saving = store.getState().saveRuleChange({ action: 'turn-off', ruleId: 'x' })
    saves[0].resolve({ model: withRequests(3), savedRuleId: null })
    await saving
    const load = store.getState().work.load
    assert.equal(load.state === 'loaded' && load.model.requests.length, 3)
  })

  it('reads the current work instead when a live model arrived while the save was in flight', async () => {
    const { store } = testStore()
    const saves: ReturnType<typeof deferred<RuleSaveResult>>[] = []
    const { source, feed, reads } = ruleSaveSource(saves)
    store.getState().startWorkSource(source)
    feed.onModel(withRequests(1))
    const saving = store.getState().saveRuleChange({ action: 'turn-off', ruleId: 'x' })
    feed.onModel(withRequests(4))
    saves[0].resolve({ model: withRequests(3), savedRuleId: null })
    await settle()
    reads[1].resolve(withRequests(5))
    const result = await saving
    assert.equal(result.model.requests.length, 3, 'the caller still gets the save\'s own answer as its receipt')
    const load = store.getState().work.load
    assert.equal(load.state === 'loaded' && load.model.requests.length, 5)
  })

  it('a save that went through stays saved when reading after it fails', async () => {
    const { store } = testStore()
    const saves: ReturnType<typeof deferred<RuleSaveResult>>[] = []
    const { source, feed, reads } = ruleSaveSource(saves)
    store.getState().startWorkSource(source)
    feed.onModel(withRequests(1))
    const saving = store.getState().saveRuleChange({ action: 'turn-off', ruleId: 'x' })
    feed.onModel(withRequests(4))
    saves[0].resolve({ model: withRequests(3), savedRuleId: null })
    await settle()
    reads[1].reject(new Error('worker restarting'))
    await saving
    assert.match(store.getState().work.readAfterSaveFailure ?? '', /worker restarting/)
    const load = store.getState().work.load
    assert.equal(load.state === 'loaded' && load.model.requests.length, 4)
  })

  it('the next read that succeeds clears a failed read after a save (Try again on the notice)', async () => {
    const { store } = testStore()
    const saves: ReturnType<typeof deferred<RuleSaveResult>>[] = []
    const { source, feed, reads } = ruleSaveSource(saves)
    store.getState().startWorkSource(source)
    feed.onModel(withRequests(1))
    const saving = store.getState().saveRuleChange({ action: 'turn-off', ruleId: 'x' })
    feed.onModel(withRequests(4))
    saves[0].resolve({ model: withRequests(3), savedRuleId: null })
    await settle()
    reads[1].reject(new Error('worker restarting'))
    await saving
    assert.ok(store.getState().work.readAfterSaveFailure)
    const retrying = store.getState().retryWorkRead()
    reads[2].resolve(withRequests(4))
    await retrying
    assert.equal(store.getState().work.readAfterSaveFailure, null)
  })

  it('a newer model from the live feed clears the notice that a save’s follow-up read failed', async () => {
    const { store } = testStore()
    const saves: ReturnType<typeof deferred<RuleSaveResult>>[] = []
    const { source, feed, reads } = ruleSaveSource(saves)
    store.getState().startWorkSource(source)
    feed.onModel(withRequests(1))
    const saving = store.getState().saveRuleChange({ action: 'turn-off', ruleId: 'x' })
    feed.onModel(withRequests(4))
    saves[0].resolve({ model: withRequests(3), savedRuleId: null })
    await settle()
    reads[1].reject(new Error('worker restarting'))
    await saving
    assert.ok(store.getState().work.readAfterSaveFailure)
    feed.onModel(withRequests(5))
    assert.equal(store.getState().work.readAfterSaveFailure, null, 'the screen shows the worker’s newer work, so it is not behind')
    const load = store.getState().work.load
    assert.equal(load.state === 'loaded' && load.model.requests.length, 5)
  })

  it('a refusal shows the snapshot the worker refused against, then rejects with the reason', async () => {
    const { store } = testStore()
    const { source, feed } = fakeSource({ saveFocusChange: () => Promise.reject(new SaveRefusedError('Area changed', withRequests(2))) })
    store.getState().startWorkSource(source)
    feed.onModel(withRequests(1))
    await assert.rejects(store.getState().saveFocusChange({ action: 'keep', focusAreaId: 'a' }), /Area changed/)
    const load = store.getState().work.load
    assert.equal(load.state === 'loaded' && load.model.requests.length, 2)
  })
})

describe('usage counts', () => {
  it('counts the page opening once, then a switch, and not another open', () => {
    const { store, usage } = testStore()
    store.getState().reportOpen()
    store.getState().reportOpen()
    store.getState().setSort('started')
    store.getState().reportOpen()
    assert.deepEqual(usage, [{ event: 'opened', view: 'feed' }])
    store.getState().goToPage('rules')
    assert.deepEqual(usage, [
      { event: 'opened', view: 'feed' },
      { event: 'switched', view: 'rules', previousView: 'feed' },
    ])
    store.getState().showUrl()
    assert.equal(usage.length, 2)
  })
})

describe('where the person is', () => {
  it('leaves a linked Review Stack card in its own history entry', () => {
    const linked = 'http://localhost/?view=review-stack&card=one&theme=dark'
    const { store, urls, back } = testStore({ href: linked })
    store.getState().goToPage('focus')
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?view=focus&theme=dark', replace: false })
    store.getState().goToPage('review-stack')
    assert.equal(urls.at(-1)?.href, 'http://localhost/?view=review-stack&theme=dark')
    back(linked)
    assert.equal(writeRoute(new URL(linked), store.getState().view).href, linked)
  })

  it('opens a deferred installation in setup and returns to My Work when complete', () => {
    const { store, urls } = testStore({ href: 'http://localhost/?view=rules' })
    store.getState().startSetup()
    assert.equal(store.getState().view.page, 'setup')
    assert.equal(new URL(urls.at(-1)!.href).searchParams.get('setup'), '1')
    store.getState().finishSetup()
    assert.equal(store.getState().view.page, 'app')
    assert.equal(store.getState().view.section, 'feed')
    assert.equal(new URL(urls.at(-1)!.href).searchParams.has('setup'), false)
  })
  it('reads its place from the URL and writes each move to it', () => {
    const { store, urls, usage } = testStore({ href: 'http://localhost/?source=sample&view=rules' })
    assert.equal(store.getState().view.section, 'rules')
    store.getState().goToFocus('fa-sync')
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&focus=fa-sync', replace: false })
    store.getState().goToPage('rules')
    assert.equal(urls.at(-1)?.href, 'http://localhost/?source=sample&view=rules')
    assert.deepEqual(usage, [{ event: 'switched', view: 'work', previousView: 'rules' }, { event: 'switched', view: 'rules', previousView: 'work' }])
  })

  it('Back shows what the URL now says', () => {
    const { store, setHref } = testStore()
    store.getState().goToPage('rules')
    setHref('http://localhost/?focus=fa-sync')
    store.getState().showUrl()
    assert.equal(store.getState().view.section, 'work')
    assert.equal(store.getState().view.focusChoice, 'fa-sync')
  })

  it('a request page reopened from the URL follows the request, and leaves for good when it leaves the feed', () => {
    const { store, urls } = testStore({ href: 'http://localhost/?view=work' })
    const { source, feed } = fakeSource()
    const [first] = LOCAL_MODEL.requests
    store.getState().openRequestPage(first)
    assert.equal(urls.at(-1)?.href, `http://localhost/?request=${first.id}`)
    store.getState().startWorkSource(source)
    feed.onModel(LOCAL_MODEL)
    assert.equal(store.getState().view.openRequest?.fromLiveFeed, true)
    feed.onModel({ ...LOCAL_MODEL, requests: LOCAL_MODEL.requests.slice(1) })
    assert.equal(store.getState().view.openRequest, null)
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?view=work', replace: true })
    feed.onModel(LOCAL_MODEL)
    assert.equal(store.getState().view.openRequest, null, 'it never reopens by itself')
  })

  it('a request\'s door and session round-trip onto a clean address; an unknown door, a value no conversation key has, or either without its request reads as none (design pass Phase 9)', () => {
    const session = conversationKey({ platform: 'claude', conversationSessionId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' })
    const on = (details: Partial<typeof NO_PAGE_DETAILS>, requestId: string | null = 'r1') =>
      writeRoute(new URL('http://localhost/'), { section: 'requests', ...NO_PAGE_DETAILS, requestsStatus: 'idle', openRequest: requestId ? { id: requestId, fromLiveFeed: null, fallback: null } : null, ...details })
    for (const part of REQUEST_PARTS) {
      const written = on({ requestPart: part })
      assert.equal(written.href, `http://localhost/?view=requests&status=idle&request=r1&part=${part}`)
      assert.deepEqual([readRoute(written).requestPart, readRoute(written).requestSession], [part, null], part)
    }
    const conversation = on({ requestPart: CONVERSATION, requestSession: session })
    assert.deepEqual([readRoute(conversation).requestPart, readRoute(conversation).requestSession], [CONVERSATION, session])
    assert.equal(conversation.searchParams.get('session'), session)
    // A session belongs to Conversation alone, and a door to a request alone.
    assert.equal(on({ requestPart: RECORDS, requestSession: session }).searchParams.has('session'), false)
    assert.deepEqual([...on({ requestPart: RECORDS }, null).searchParams.keys()], ['view', 'status'])
    const read = (query: string) => { const route = readRoute(new URL(`http://localhost/?view=requests&${query}`)); return [route.requestPart, route.requestSession] }
    assert.deepEqual(read('request=r1&part=elsewhere'), [null, null], 'a door no list names reads as none')
    assert.deepEqual(read(`request=r1&part=${CONVERSATION}&session=not-a-key`), [CONVERSATION, null], 'a value no conversation key has reads as none')
    assert.deepEqual(read(`request=r1&part=${RECORDS}&session=${encodeURIComponent(session)}`), [RECORDS, null], 'a session off Conversation reads as none')
    assert.deepEqual(read(`part=${CONVERSATION}&session=${encodeURIComponent(session)}`), [null, null], 'without a request, neither')
  })

  it('a request\'s page opens from its top over the page shown, keeping that page\'s address; a door and a session are entries of their own, and Back returns to each, then to exactly that page\'s address (design pass Phase 9)', () => {
    const list = 'http://localhost/?source=sample&view=requests&status=idle&q=sync'
    const { store, urls, back } = testStore({ href: list })
    const [first] = LOCAL_MODEL.requests
    const session = conversationKey({ platform: 'claude', conversationSessionId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d' })
    store.getState().openRequestPage(first)
    const requestHref = `${list}&request=${first.id}`
    assert.deepEqual(urls.at(-1), { href: requestHref, replace: false })
    assert.deepEqual(store.getState().view.scrollAsk?.target, { to: 'top' }, 'a request is a page: it opens from its top')
    assert.deepEqual([store.getState().view.requestsStatus, store.getState().view.requestsWords], ['idle', 'sync'], 'the list it was opened from stays in the address')
    store.getState().showRequestPart(RECORDS)
    assert.deepEqual(urls.at(-1), { href: `${requestHref}&part=${RECORDS}`, replace: false })
    store.getState().showRequestPart(CONVERSATION, session)
    const sessionHref = `${requestHref}&part=${CONVERSATION}&session=${encodeURIComponent(session)}`
    assert.deepEqual([urls.at(-1), store.getState().view.scrollAsk?.target], [{ href: sessionHref, replace: false }, { to: 'top' }])
    // A session the request does not list goes from the address in place.
    store.getState().showRequestPart(CONVERSATION, null, { replace: true })
    assert.deepEqual(urls.at(-1), { href: `${requestHref}&part=${CONVERSATION}`, replace: true })
    back(`${requestHref}&part=${RECORDS}`, 300)
    assert.deepEqual([store.getState().view.requestPart, store.getState().view.requestSession, store.getState().view.scrollAsk?.target], [RECORDS, null, { to: 'position', y: 300 }])
    back(requestHref, 0)
    assert.deepEqual([store.getState().view.openRequest?.id, store.getState().view.requestPart], [first.id, null])
    back(list, 1800)
    assert.deepEqual([store.getState().view.openRequest, store.getState().view.requestsStatus, store.getState().view.requestsWords, store.getState().view.scrollAsk?.target],
      [null, 'idle', 'sync', { to: 'position', y: 1800 }], 'Back returns to exactly the list it was opened from, where it was left')
    // A place in the bar, a crumb or another page leaves the request's page and its door.
    store.getState().openRequestPage(first)
    store.getState().showRequestPart(RECORDS)
    store.getState().goToPage('focus')
    assert.deepEqual([store.getState().view.openRequest, store.getState().view.requestPart, urls.at(-1)?.href], [null, null, 'http://localhost/?source=sample&view=focus'])
    store.getState().openRequestPage(first)
    store.getState().goToFocus('fa-viewer', { sub: VIEWER_CARD })
    assert.deepEqual([store.getState().view.openRequest, urls.at(-1)?.href], [null, `http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}`])
    store.getState().openRequestPage(first)
    store.getState().showRequests({ status: 'working' })
    assert.deepEqual([store.getState().view.openRequest, urls.at(-1)?.href], [null, 'http://localhost/?source=sample&view=requests&status=working'])
  })

  it('every page round-trips through the address: written onto a clean address, it reads back as the same place', () => {
    const hrefs = [
      ...WORK_VIEW_SECTIONS.map((section) => `http://localhost/?view=${section}`),
      'http://localhost/?source=sample&view=requests',
      'http://localhost/?focus=fa-sync',
      'http://localhost/?focus=other',
      'http://localhost/?focus=fa-sync&request=r1',
      'http://localhost/?view=requests&request=r1',
      'http://localhost/?view=find&q=viewer%20sync',
      'http://localhost/?view=find&q=viewer&request=r1',
      ...CARD_GROUPS.map((group) => `http://localhost/?view=requests&status=${group.id}`),
      'http://localhost/?view=requests&status=working&request=r1',
      ...REQUESTS_GROUPINGS.map((by) => `http://localhost/?view=requests&by=${by}`),
      'http://localhost/?view=requests&by=agent&request=r1',
      ...['fa-sync', OTHER_FOCUS_AREA_ID, NOT_SORTED_AREA].map((area) => `http://localhost/?view=requests&area=${area}`),
      'http://localhost/?view=requests&closed=1',
      'http://localhost/?view=requests&q=viewer%20sync',
      'http://localhost/?view=requests&status=idle&area=fa-sync&closed=1&request=r1&q=sync',
      'http://localhost/?view=focus&q=viewer%20sync',
      ...FOCUS_AREA_ORDERS.map((order) => `http://localhost/?view=focus&order=${order}`),
      `http://localhost/?view=focus&q=sync&order=${FOCUS_AREA_ORDERS[1]}`,
      ...MONTH_ORDERS.map((order) => `http://localhost/?view=past-focus&order=${order}`),
      ...AREA_TABS.map((tab) => `http://localhost/?focus=fa-viewer&tab=${tab}`),
      `http://localhost/?focus=fa-viewer&sub=${VIEWER_CARD}`,
      `http://localhost/?focus=fa-viewer&sub=${MORE_IN_AREA}`,
      `http://localhost/?focus=fa-viewer&sub=${VIEWER_CARD}&request=r1`,
      ...REQUEST_PARTS.map((part) => `http://localhost/?view=requests&status=idle&request=r1&part=${part}`),
      `http://localhost/?focus=fa-viewer&sub=${VIEWER_CARD}&request=r1&part=${CONVERSATION}&session=${encodeURIComponent(conversationKey({ platform: 'codex', conversationSessionId: 'abc' }))}`,
      ...RULES_TABS.map((tab) => `http://localhost/?view=rules&tab=${tab}`),
      'http://localhost/?view=rules&q=draft%20pr',
      `http://localhost/?view=rules&tab=${RULES_TABS[1]}&request=r1`,
    ]
    for (const href of hrefs) {
      const route = readRoute(new URL(href))
      const place = {
        section: route.section, focusChoice: route.focusChoice, openRequest: route.requestId ? { id: route.requestId, fromLiveFeed: null, fallback: null } : null, findQuery: route.findQuery,
        requestsStatus: route.requestsStatus, requestsBy: route.requestsBy, requestsArea: route.requestsArea, requestsClosed: route.requestsClosed, requestsWords: route.requestsWords,
        focusAreasWords: route.focusAreasWords, focusAreasOrder: route.focusAreasOrder, monthsOrder: route.monthsOrder,
        areaTab: route.areaTab, areaSub: route.areaSub, requestPart: route.requestPart, requestSession: route.requestSession,
        rulesTab: route.rulesTab, rulesWords: route.rulesWords,
      }
      // Only what writeRoute writes can come back: the clean address keeps just the source, which is not the place's.
      const clean = new URL('http://localhost/')
      const source = new URL(href).searchParams.get('source')
      if (source) clean.searchParams.set('source', source)
      assert.deepEqual(readRoute(writeRoute(clean, place)), route, href)
    }
    // The store writes each page's address on a move to it, and Back to that address shows the same page.
    for (const section of WORK_VIEW_SECTIONS) {
      const { store, urls, back } = testStore({ href: 'http://localhost/?source=sample&focus=fa-sync' })
      store.getState().goToPage(section)
      const written = urls.at(-1)!.href
      assert.equal(readRoute(new URL(written)).section, section, section)
      assert.equal(new URL(written).searchParams.get('source'), 'sample', section)
      store.getState().goToFocus('fa-sync')
      back(written)
      assert.deepEqual([store.getState().view.section, store.getState().view.focusChoice], [section, null], section)
    }
  })

  it('Find work\'s words live in the address on its page only: written in place as they are typed, empty or elsewhere they read as none', () => {
    assert.equal(readRoute(new URL('http://localhost/?view=find&q=viewer')).findQuery, 'viewer')
    assert.equal(readRoute(new URL('http://localhost/?view=find&q=')).findQuery, null, 'empty words are none')
    assert.equal(readRoute(new URL('http://localhost/?view=find')).findQuery, null)
    assert.equal(readRoute(new URL('http://localhost/?view=rules&q=viewer')).findQuery, null, 'on another page the words are no detail of it')
    assert.equal(writeRoute(new URL('http://localhost/?view=rules&q=viewer'), { section: 'rules', openRequest: null, ...NO_PAGE_DETAILS, findQuery: 'viewer' }).searchParams.has('q'), false)
    const { store, urls, back } = testStore({ href: 'http://localhost/?source=sample' })
    store.getState().goToPage('find')
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&view=find', replace: false })
    store.getState().setFindQuery('view')
    store.getState().setFindQuery('viewer')
    assert.deepEqual(urls.slice(-2), [{ href: 'http://localhost/?source=sample&view=find&q=view', replace: true }, { href: 'http://localhost/?source=sample&view=find&q=viewer', replace: true }], 'each word replaces the entry: Back leaves Find work, not one letter')
    assert.equal(store.getState().view.findQuery, 'viewer')
    // A result opened from Find work keeps the words; another page drops them, and Back brings them again.
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    assert.equal(urls.at(-1)?.href, `http://localhost/?source=sample&view=find&q=viewer&request=${LOCAL_MODEL.requests[0].id}`)
    store.getState().goToPage('rules')
    assert.deepEqual([store.getState().view.findQuery, new URL(urls.at(-1)!.href).searchParams.has('q')], [null, false])
    back('http://localhost/?source=sample&view=find&q=viewer')
    assert.deepEqual([store.getState().view.section, store.getState().view.findQuery], ['find', 'viewer'])
    store.getState().setFindQuery('')
    assert.equal(urls.at(-1)?.href, 'http://localhost/?source=sample&view=find', 'clearing the box clears the address')
  })

  it('Focus areas\' Current find words and order, and Past focus\'s order, live in the address on their tab only: each round-trips onto a clean address; empty, unknown or on another page they read as none', () => {
    const on = (section: 'focus' | 'past-focus', details: Partial<typeof NO_PAGE_DETAILS>) => writeRoute(new URL('http://localhost/'), { section, openRequest: null, ...NO_PAGE_DETAILS, ...details })
    for (const order of FOCUS_AREA_ORDERS) {
      const written = on('focus', { focusAreasOrder: order })
      assert.equal(written.href, `http://localhost/?view=focus&order=${order}`)
      assert.deepEqual([readRoute(written).focusAreasOrder, readRoute(written).monthsOrder], [order, null], order)
    }
    for (const order of MONTH_ORDERS) {
      const written = on('past-focus', { monthsOrder: order })
      assert.equal(written.href, `http://localhost/?view=past-focus&order=${order}`)
      assert.deepEqual([readRoute(written).monthsOrder, readRoute(written).focusAreasOrder], [order, null], order)
    }
    const words = on('focus', { focusAreasWords: 'viewer sync' })
    assert.deepEqual([words.href, readRoute(words).focusAreasWords, readRoute(words).requestsWords, readRoute(words).findQuery], ['http://localhost/?view=focus&q=viewer+sync', 'viewer sync', null, null])
    const both = on('focus', { focusAreasWords: 'sync', focusAreasOrder: FOCUS_AREA_ORDERS[1] })
    assert.deepEqual(readRoute(both), { ...readRoute(new URL('http://localhost/?view=focus')), focusAreasWords: 'sync', focusAreasOrder: FOCUS_AREA_ORDERS[1] })
    // Empty, or a value neither list names, reads as none; one tab's order is no order of the other's.
    assert.deepEqual([readRoute(new URL('http://localhost/?view=focus&q=')).focusAreasWords, readRoute(new URL('http://localhost/?view=focus&order=')).focusAreasOrder], [null, null])
    for (const order of ['newest-first', 'Priority', 'oldest', ...MONTH_ORDERS]) assert.equal(readRoute(new URL(`http://localhost/?view=focus&order=${order}`)).focusAreasOrder, null, order)
    for (const order of ['oldest', 'Newest', ...FOCUS_AREA_ORDERS]) assert.equal(readRoute(new URL(`http://localhost/?view=past-focus&order=${order}`)).monthsOrder, null, order)
    // On another page none of them is a detail of it, nor written.
    for (const href of [`http://localhost/?view=suggested&q=sync&order=${FOCUS_AREA_ORDERS[1]}`, `http://localhost/?q=sync&order=${MONTH_ORDERS[1]}`, `http://localhost/?view=requests&order=${FOCUS_AREA_ORDERS[1]}`]) {
      const route = readRoute(new URL(href))
      assert.deepEqual([route.focusAreasWords, route.focusAreasOrder, route.monthsOrder], [null, null, null], href)
    }
    const elsewhere = writeRoute(new URL('http://localhost/'), { section: 'suggested', openRequest: null, ...NO_PAGE_DETAILS, focusAreasWords: 'sync', focusAreasOrder: FOCUS_AREA_ORDERS[1], monthsOrder: MONTH_ORDERS[1] })
    assert.equal(elsewhere.href, 'http://localhost/?view=suggested')
  })

  it('on Current each word replaces the entry and an order is a history entry; another page drops them, and Back brings the words and the order again', () => {
    const { store, urls, back } = testStore({ href: 'http://localhost/?source=sample&view=focus' })
    const asked = store.getState().view.scrollAsk?.sequence
    store.getState().setFocusAreasWords('vie')
    store.getState().setFocusAreasWords('viewer')
    assert.deepEqual(urls.slice(-2), [
      { href: 'http://localhost/?source=sample&view=focus&q=vie', replace: true },
      { href: 'http://localhost/?source=sample&view=focus&q=viewer', replace: true },
    ], 'each word replaces the entry: Back leaves Current, not one letter')
    const [, needsYouFirst] = FOCUS_AREA_ORDERS
    store.getState().setFocusAreasOrder(needsYouFirst)
    const chosen = `http://localhost/?source=sample&view=focus&q=viewer&order=${needsYouFirst}`
    assert.deepEqual(urls.at(-1), { href: chosen, replace: false })
    assert.equal(store.getState().view.scrollAsk?.sequence, asked, 'an order asks for no scroll')
    // An area's page drops them; Back to Current brings them again, so the list is the one the window was scrolled on.
    store.getState().goToFocus(LOCAL_MODEL.focusAreas[0].id)
    assert.deepEqual([store.getState().view.focusAreasWords, store.getState().view.focusAreasOrder, new URL(urls.at(-1)!.href).searchParams.has('order')], [null, null, false])
    back(chosen)
    assert.deepEqual([store.getState().view.section, store.getState().view.focusAreasWords, store.getState().view.focusAreasOrder], ['focus', 'viewer', needsYouFirst])
    store.getState().setFocusAreasWords('')
    assert.equal(urls.at(-1)?.href, `http://localhost/?source=sample&view=focus&order=${needsYouFirst}`, 'clearing the box clears the words from the address')
    // Past focus's order: a history entry on its tab; a tab of its own opens with none.
    store.getState().goToPage('past-focus')
    assert.equal(store.getState().view.focusAreasOrder, null)
    const [, busiestFirst] = MONTH_ORDERS
    store.getState().setMonthsOrder(busiestFirst)
    assert.deepEqual(urls.at(-1), { href: `http://localhost/?source=sample&view=past-focus&order=${busiestFirst}`, replace: false })
    store.getState().goToPage('build-story')
    assert.equal(new URL(urls.at(-1)!.href).searchParams.has('order'), false)
    back(`http://localhost/?source=sample&view=past-focus&order=${busiestFirst}`)
    assert.deepEqual([store.getState().view.section, store.getState().view.monthsOrder], ['past-focus', busiestFirst])
  })

  it('Requests\' status tab and grouping live in the address on its page only: each round-trips, and a value neither list names, or another page, reads as none', () => {
    // Every status tab and every grouping, written onto a clean address, read back as the same.
    for (const group of CARD_GROUPS) {
      const route = readRoute(new URL(`http://localhost/?view=requests&status=${group.id}`))
      assert.deepEqual([route.section, route.requestsStatus, route.requestsBy], ['requests', group.id, null], group.id)
      const written = writeRoute(new URL('http://localhost/'), { section: 'requests', openRequest: null, ...NO_PAGE_DETAILS, requestsStatus: group.id })
      assert.equal(written.href, `http://localhost/?view=requests&status=${group.id}`)
    }
    for (const by of REQUESTS_GROUPINGS) {
      const written = writeRoute(new URL('http://localhost/'), { section: 'requests', openRequest: null, ...NO_PAGE_DETAILS, requestsBy: by })
      assert.equal(written.href, `http://localhost/?view=requests&by=${by}`)
      assert.deepEqual([readRoute(written).requestsBy, readRoute(written).requestsStatus], [by, null])
    }
    // Unknown values, and either detail on another page, read as none and are not written back.
    assert.equal(readRoute(new URL('http://localhost/?view=requests&status=parked')).requestsStatus, null)
    assert.equal(readRoute(new URL('http://localhost/?view=requests&status=')).requestsStatus, null)
    assert.equal(readRoute(new URL('http://localhost/?view=requests&by=person')).requestsBy, null)
    assert.deepEqual([readRoute(new URL('http://localhost/?view=rules&status=working&by=agent')).requestsStatus, readRoute(new URL('http://localhost/?view=rules&status=working&by=agent')).requestsBy], [null, null])
    assert.deepEqual([readRoute(new URL('http://localhost/?status=working')).requestsStatus, readRoute(new URL('http://localhost/?by=agent')).requestsBy], [null, null])
    // By agent has no status tabs: a status beside it is no detail of it.
    assert.deepEqual([readRoute(new URL('http://localhost/?view=requests&by=agent&status=working')).requestsStatus, readRoute(new URL('http://localhost/?view=requests&by=agent&status=working')).requestsBy], [null, 'agent'])
    const other = writeRoute(new URL('http://localhost/?view=requests&status=working&by=agent'), { section: 'rules', openRequest: null, ...NO_PAGE_DETAILS, requestsStatus: 'working', requestsBy: 'agent' })
    assert.deepEqual([other.searchParams.has('status'), other.searchParams.has('by')], [false, false])
  })

  it('Requests\' area, closed choice and find words live in the address on its list only: each round-trips onto a clean address; empty, unknown, on another page or beside By agent they read as none', () => {
    const onList = (details: Partial<typeof NO_PAGE_DETAILS>) => writeRoute(new URL('http://localhost/'), { section: 'requests', openRequest: null, ...NO_PAGE_DETAILS, ...details })
    // Each area choice: an area's id, Other's and the requests not sorted yet.
    for (const area of [LOCAL_MODEL.focusAreas[0].id, OTHER_FOCUS_AREA_ID, NOT_SORTED_AREA]) {
      const written = onList({ requestsArea: area })
      assert.equal(written.href, `http://localhost/?view=requests&area=${area}`)
      assert.equal(readRoute(written).requestsArea, area)
    }
    const closed = onList({ requestsClosed: true })
    assert.deepEqual([closed.href, readRoute(closed).requestsClosed], ['http://localhost/?view=requests&closed=1', true])
    const words = onList({ requestsWords: 'viewer sync' })
    assert.deepEqual([words.href, readRoute(words).requestsWords], ['http://localhost/?view=requests&q=viewer+sync', 'viewer sync'])
    const all = onList({ requestsStatus: 'idle', requestsArea: OTHER_FOCUS_AREA_ID, requestsClosed: true, requestsWords: 'sync' })
    assert.equal(all.href, 'http://localhost/?view=requests&status=idle&area=other&closed=1&q=sync')
    assert.deepEqual(readRoute(all), { ...readRoute(new URL('http://localhost/?view=requests')), requestsStatus: 'idle', requestsArea: OTHER_FOCUS_AREA_ID, requestsClosed: true, requestsWords: 'sync' })
    // A closed flag that is not the flag, an empty area or empty words read as none.
    for (const flag of ['0', 'yes', 'true', '']) assert.equal(readRoute(new URL(`http://localhost/?view=requests&closed=${flag}`)).requestsClosed, false, flag)
    assert.deepEqual([readRoute(new URL('http://localhost/?view=requests&area=')).requestsArea, readRoute(new URL('http://localhost/?view=requests&q=')).requestsWords], [null, null])
    // On another page, or beside By agent (it has no tabs and no filter), none of them is a detail of it, nor written.
    for (const href of ['http://localhost/?view=rules&area=other&closed=1&q=sync', 'http://localhost/?area=other&closed=1', 'http://localhost/?view=requests&by=agent&area=other&closed=1&q=sync']) {
      const route = readRoute(new URL(href))
      assert.deepEqual([route.requestsArea, route.requestsClosed, route.requestsWords], [null, false, null], href)
    }
    const beside = writeRoute(new URL('http://localhost/'), { section: 'requests', openRequest: null, ...NO_PAGE_DETAILS, requestsBy: 'agent', requestsArea: OTHER_FOCUS_AREA_ID, requestsClosed: true, requestsWords: 'sync', requestsStatus: 'idle' })
    assert.equal(beside.href, 'http://localhost/?view=requests&by=agent')
    const elsewhere = writeRoute(new URL('http://localhost/'), { section: 'rules', openRequest: null, ...NO_PAGE_DETAILS, requestsArea: OTHER_FOCUS_AREA_ID, requestsClosed: true, requestsWords: 'sync' })
    assert.equal(elsewhere.href, 'http://localhost/?view=rules')
  })

  it('once the work is read, an area no request sits in reads as every area, and an address naming what Requests does not apply is rewritten in place', async () => {
    const present = requestsAreaChoices(LOCAL_MODEL.requests, LOCAL_MODEL.focusAreas)
    assert.ok(present.length > 0, 'the sample has requests in an area')
    const read = async (href: string) => {
      const { store, urls } = testStore({ href })
      const { source, reads } = fakeSource()
      store.getState().startWorkSource(source)
      reads[0].resolve(LOCAL_MODEL)
      await settle()
      return { view: store.getState().view, urls }
    }
    // An area merged away, dismissed or never in the work: kept while the work is read, then every area, in place.
    const gone = await read('http://localhost/?source=sample&view=requests&area=fa-not-in-the-work&q=sync')
    assert.deepEqual([gone.view.requestsArea, gone.view.requestsWords, gone.urls], [null, 'sync', [{ href: 'http://localhost/?source=sample&view=requests&q=sync', replace: true }]])
    // An area some request sits in keeps its address.
    const kept = await read(`http://localhost/?source=sample&view=requests&area=${present[0]}`)
    assert.deepEqual([kept.view.requestsArea, kept.urls], [present[0], []])
    // A status (or any list detail) typed beside By agent, and a value no list names, leave the address.
    const typed = await read('http://localhost/?source=sample&view=requests&by=agent&status=idle&closed=1')
    assert.deepEqual([typed.view.requestsBy, typed.view.requestsStatus, typed.urls], ['agent', null, [{ href: 'http://localhost/?source=sample&view=requests&by=agent', replace: true }]])
    const unknown = await read('http://localhost/?source=sample&view=requests&status=parked&closed=yes')
    assert.deepEqual([unknown.view.requestsStatus, unknown.view.requestsClosed, unknown.urls], [null, false, [{ href: 'http://localhost/?source=sample&view=requests', replace: true }]])
    // Another page's address is not Requests' to rewrite.
    assert.deepEqual((await read('http://localhost/?view=rules&status=idle')).urls, [])
  })

  it('on Requests\' list a status tab keeps the area, the closed choice and the words; an area and the closed choice are history entries, each word replaces the entry; By agent drops them and Back brings them back', () => {
    const { store, urls, back } = testStore({ href: 'http://localhost/?source=sample&view=requests' })
    const asked = store.getState().view.scrollAsk?.sequence
    store.getState().showRequests({ area: OTHER_FOCUS_AREA_ID })
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&view=requests&area=other', replace: false })
    store.getState().showRequests({ closed: true })
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&view=requests&area=other&closed=1', replace: false })
    store.getState().setRequestsWords('vie')
    store.getState().setRequestsWords('viewer')
    assert.deepEqual(urls.slice(-2), [
      { href: 'http://localhost/?source=sample&view=requests&area=other&closed=1&q=vie', replace: true },
      { href: 'http://localhost/?source=sample&view=requests&area=other&closed=1&q=viewer', replace: true },
    ], 'each word replaces the entry: Back takes the last choice back, not one letter')
    store.getState().showRequests({ status: 'idle' })
    // A detail joins the address after those already in it.
    const filtered = 'http://localhost/?source=sample&view=requests&area=other&closed=1&q=viewer&status=idle'
    assert.deepEqual(urls.at(-1), { href: filtered, replace: false })
    assert.equal(store.getState().view.scrollAsk?.sequence, asked, 'a tab, an area and the closed choice ask for no scroll')
    // A request opened from the list keeps them; Back, the address is the list's again.
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    assert.equal(urls.at(-1)?.href, `${filtered}&request=${LOCAL_MODEL.requests[0].id}`)
    back(filtered)
    assert.equal(store.getState().view.openRequest, null)
    // Every area again, and the open requests: only those details change.
    store.getState().showRequests({ area: null, closed: false })
    assert.equal(urls.at(-1)?.href, 'http://localhost/?source=sample&view=requests&q=viewer&status=idle')
    // By agent has none of them; Request list opens the list plain; Back brings the filtered list back.
    store.getState().showRequests({ by: 'agent' })
    const { requestsStatus, requestsArea, requestsClosed, requestsWords } = store.getState().view
    assert.deepEqual([urls.at(-1)?.href, requestsStatus, requestsArea, requestsClosed, requestsWords], ['http://localhost/?source=sample&view=requests&by=agent', null, null, false, null])
    store.getState().showRequests({})
    assert.equal(urls.at(-1)?.href, 'http://localhost/?source=sample&view=requests')
    store.getState().goToPage('rules')
    back(filtered, 480)
    const restored = store.getState().view
    assert.deepEqual([restored.section, restored.requestsStatus, restored.requestsArea, restored.requestsClosed, restored.requestsWords, restored.scrollAsk?.target],
      ['requests', 'idle', OTHER_FOCUS_AREA_ID, true, 'viewer', { to: 'position', y: 480 }])
    // The bar's Requests (any page move) opens the list with none of them.
    store.getState().goToPage('requests')
    assert.equal(urls.at(-1)?.href, 'http://localhost/?source=sample&view=requests')
  })

  it('a status tab is a history entry that leaves the window where it is; the bar\'s Requests opens on All; Back brings the tab back', () => {
    const { store, urls, back } = testStore({ href: 'http://localhost/?source=sample&view=rules' })
    store.getState().showRequests({ status: 'working' })
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&view=requests&status=working', replace: false })
    assert.deepEqual(store.getState().view.scrollAsk?.target, { to: 'top' }, 'from another page, Requests opens at its top')
    const asked = store.getState().view.scrollAsk?.sequence
    store.getState().showRequests({ status: 'idle' })
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&view=requests&status=idle', replace: false })
    assert.equal(store.getState().view.scrollAsk?.sequence, asked, 'a tab asks for no scroll')
    // A request opened from a tab keeps it; Back, the address is the tab's again.
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    assert.equal(urls.at(-1)?.href, `http://localhost/?source=sample&view=requests&status=idle&request=${LOCAL_MODEL.requests[0].id}`)
    back('http://localhost/?source=sample&view=requests&status=idle')
    // By agent drops the tab and opens at its top; the list comes back on All.
    store.getState().showRequests({ by: 'agent' })
    assert.deepEqual([urls.at(-1)?.href, store.getState().view.requestsStatus, store.getState().view.scrollAsk?.target], ['http://localhost/?source=sample&view=requests&by=agent', null, { to: 'top' }])
    store.getState().showRequests({})
    assert.equal(urls.at(-1)?.href, 'http://localhost/?source=sample&view=requests')
    // Back and Forward bring the tab and the grouping back with the place.
    back('http://localhost/?source=sample&view=requests&status=idle', 640)
    assert.deepEqual([store.getState().view.section, store.getState().view.requestsStatus, store.getState().view.requestsBy, store.getState().view.scrollAsk?.target], ['requests', 'idle', null, { to: 'position', y: 640 }])
    back('http://localhost/?source=sample&view=requests&by=agent', 0)
    assert.deepEqual([store.getState().view.requestsStatus, store.getState().view.requestsBy], [null, 'agent'])
    // The bar's Requests (any page move) opens the list on All; another page leaves both details behind.
    store.getState().goToPage('requests')
    assert.deepEqual([urls.at(-1)?.href, store.getState().view.requestsStatus, store.getState().view.requestsBy], ['http://localhost/?source=sample&view=requests', null, null])
    store.getState().showRequests({ status: 'shipped' })
    store.getState().goToFocus('fa-sync')
    assert.deepEqual([store.getState().view.requestsStatus, new URL(urls.at(-1)!.href).searchParams.has('status')], [null, false])
  })

  it('a rule Find work opens lands My Rules at that rule once it has drawn', () => {
    const { store } = testStore({ href: 'http://localhost/?view=find&q=draft' })
    store.getState().goToPage('rules', { elementId: 'rule-no-draft-pr' })
    assert.deepEqual([store.getState().view.section, store.getState().view.scrollAsk?.target], ['rules', { to: 'element', elementId: 'rule-no-draft-pr' }])
  })

  it('old addresses still land: the home anchors, Suggested, Past focus and an area with its request', () => {
    const at = (href: string) => {
      const view = testStore({ href }).store.getState().view
      return { section: view.section, focusChoice: view.focusChoice, request: view.openRequest?.id ?? null, scrollAsk: view.scrollAsk?.target ?? null }
    }
    assert.deepEqual(at('http://localhost/#all-requests'), { section: 'requests', focusChoice: null, request: null, scrollAsk: null })
    // Focus areas is a page of its own (design pass Phase 6): it opens at its top, as every page does.
    assert.deepEqual(at('http://localhost/#focus-areas'), { section: 'focus', focusChoice: null, request: null, scrollAsk: null })
    assert.deepEqual(at('http://localhost/?view=suggested'), { section: 'suggested', focusChoice: null, request: null, scrollAsk: null })
    assert.deepEqual(at('http://localhost/?view=past-focus'), { section: 'past-focus', focusChoice: null, request: null, scrollAsk: null })
    assert.deepEqual(at('http://localhost/?focus=fa-sync&request=r1'), { section: 'work', focusChoice: 'fa-sync', request: 'r1', scrollAsk: null })
    // An anchor only ever named a place on the home page: with another page or an area, or any other fragment, it is ignored.
    assert.deepEqual(at('http://localhost/?view=rules#all-requests').section, 'rules')
    assert.deepEqual(at('http://localhost/?focus=fa-sync#all-requests'), { section: 'work', focusChoice: 'fa-sync', request: null, scrollAsk: null })
    assert.deepEqual(at('http://localhost/#somewhere'), { section: 'feed', focusChoice: null, request: null, scrollAsk: null })
    // The next move writes the page's own address, without the old anchor.
    const { store, urls } = testStore({ href: 'http://localhost/#focus-areas' })
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    assert.equal(urls.at(-1)?.href, `http://localhost/?view=focus&request=${LOCAL_MODEL.requests[0].id}`, 'the request keeps the same page\'s address')
  })

  it('each place opens the page its address names, and the bar marks the place each page sits under', () => {
    for (const place of [...MY_WORK_PLACES, ...OTHER_WORK_PLACES]) assert.equal(readRoute(new URL(place.address, 'http://localhost/')).section, place.id, place.label)
    // Memory's bar links to Find work by the address app-places gives it (design pass Phase 11): this page's own address.
    assert.equal(readRoute(new URL(FIND_WORK_PLACE.address, 'http://localhost/')).section, 'find')
    assert.equal(writeRoute(new URL('http://localhost/'), { section: 'find', openRequest: null, ...NO_PAGE_DETAILS }).href, new URL(FIND_WORK_PLACE.address, 'http://localhost/').href)
    const marked = (href: string) => { const route = readRoute(new URL(href)); return activePlace({ ...route, openRequest: route.requestId ? { id: route.requestId, fromLiveFeed: null, fallback: null } : null }) }
    // Focus areas' tabs and the Build story page reached from Past focus sit under Focus areas (design pass Phase 7).
    assert.deepEqual(['/', '/?view=focus', '/?view=suggested', '/?view=past-focus', '/?view=build-story', '/?focus=fa-sync', '/?focus=other', '/?view=requests', '/?view=review-stack', '/?view=rules&tab=dismissed']
      .map((path) => marked(`http://localhost${path}`)), ['feed', 'focus', 'focus', 'focus', 'focus', 'focus', 'focus', 'requests', 'review-stack', 'rules'])
    // Find work, Workspace and Machine and sync are reached from the bar's own links, which mark themselves: no place.
    assert.deepEqual(['/?view=find', '/?view=workspace', '/?view=machine'].map((path) => marked(`http://localhost${path}`)), [null, null, null])
    // A request's page sits under Requests, whichever page it was opened from (design pass Phase 9, Codex's mockups).
    assert.deepEqual(['/?request=r1', `/?focus=fa-sync&request=r1&part=${RECORDS}`, '/?view=find&q=x&request=r1', '/?view=rules&request=r1'].map((path) => marked(`http://localhost${path}`)), ['requests', 'requests', 'requests', 'requests'])
  })

  it('opens Feed on either host and preserves old request, area and sample links', () => {
    for (const base of ['http://localhost/', 'https://cmem.ai/work']) {
      const at = (search: string) => readRoute(new URL(base + search))
      assert.equal(at('').section, 'feed')
      assert.equal(at('?source=sample').section, 'work')
      assert.equal(at('?view=work').section, 'work')
      assert.deepEqual([at('?request=r').section, at('?request=r').requestId], ['work', 'r'])
      assert.deepEqual([at('?focus=f').section, at('?focus=f').focusChoice], ['work', 'f'])
      assert.deepEqual([at('?view=library&asset=a&request=r').section, at('?view=library&asset=a&request=r').requestId], ['library', null])
      assert.equal(at('?setup=1').page, 'setup')
    }
  })

  it('drops the detail and filter parameters when a reader changes place, retaining the host path and theme', () => {
    const detail = 'https://cmem.ai/work?view=feed&entry=e&wfProject=p&wfPerson=u&theme=dark'
    const { store, urls, back } = testStore({ href: detail })
    store.getState().goToPage('library')
    assert.deepEqual(urls.at(-1), { href: 'https://cmem.ai/work?view=library&theme=dark', replace: false })
    back(detail)
    assert.equal(store.getState().view.section, 'feed')
    back('https://cmem.ai/work?view=library&asset=a&wfType=pdf')
    store.getState().goToPage('requests')
    assert.equal(urls.at(-1)?.href, 'https://cmem.ai/work?view=requests')
    store.getState().goToPage('work')
    assert.equal(urls.at(-1)?.href, 'https://cmem.ai/work?view=work')
  })

  it('a move scrolls its page once it has drawn: every page from its top, Focus areas included', () => {
    const { store } = testStore({ href: 'http://localhost/?view=rules' })
    assert.equal(store.getState().view.scrollAsk, null, 'an address opened on a page asks for nothing')
    const asked = () => store.getState().view.scrollAsk
    store.getState().goToPage('requests')
    assert.deepEqual(asked(), { sequence: 1, target: { to: 'top' } }, 'Requests is a page of its own (design pass Phase 5)')
    store.getState().goToPage('focus')
    assert.deepEqual(asked(), { sequence: 2, target: { to: 'top' } }, 'Focus areas is a page of its own (design pass Phase 6)')
    store.getState().goToFocus('fa-sync')
    assert.deepEqual(asked(), { sequence: 3, target: { to: 'top' } })
    store.getState().goToPage('review-stack')
    assert.deepEqual(asked(), { sequence: 4, target: { to: 'top' } })
    store.getState().goToPage('review-stack')
    assert.deepEqual(asked(), { sequence: 5, target: { to: 'top' } }, 'pressing the place shown again is a new ask: back to its top')
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    assert.deepEqual(asked(), { sequence: 6, target: { to: 'top' } }, 'a request is a page of its own (design pass Phase 9)')
  })

  it('Back and Forward restore the place and where the person left it scrolled', () => {
    const { store, urls, back } = testStore({ href: 'http://localhost/?view=requests' })
    store.getState().goToPage('rules')
    assert.equal(urls.at(-1)?.href, 'http://localhost/?view=rules')
    back('http://localhost/?view=requests', 1840)
    assert.deepEqual([store.getState().view.section, store.getState().view.scrollAsk?.target], ['requests', { to: 'position', y: 1840 }])
    back('http://localhost/?view=rules', 320)
    assert.deepEqual([store.getState().view.section, store.getState().view.scrollAsk?.target], ['rules', { to: 'position', y: 320 }], 'Forward')
    assert.equal(urls.length, 1, 'Back and Forward write no address of their own')
    // An entry with no known position (a link to #main-content made it) leaves the window where it is.
    const before = store.getState().view.scrollAsk
    back('http://localhost/?view=rules#main-content', null)
    assert.equal(store.getState().view.scrollAsk, before)
  })

  it('a reload opens where the person left that entry scrolled, else at the page\'s top', () => {
    assert.deepEqual(testStore({ href: 'http://localhost/?view=requests', scrolledTo: 2400 }).store.getState().view.scrollAsk, { sequence: 1, target: { to: 'position', y: 2400 } })
    assert.deepEqual(testStore({ href: 'http://localhost/?view=rules', scrolledTo: 0 }).store.getState().view.scrollAsk, { sequence: 1, target: { to: 'position', y: 0 } })
    assert.equal(testStore({ href: 'http://localhost/?view=focus' }).store.getState().view.scrollAsk, null, 'Focus areas opens at its top, as the browser opens it')
    assert.equal(testStore({ href: 'http://localhost/?view=requests' }).store.getState().view.scrollAsk, null, 'Requests opens at its top')
  })

  it('opening a request keeps the page it opens from; Back goes back to that page\'s address', () => {
    const { store, urls, back } = testStore({ href: 'http://localhost/?view=requests' })
    const [first] = LOCAL_MODEL.requests
    store.getState().openRequestPage(first)
    assert.equal(urls.at(-1)?.href, `http://localhost/?view=requests&request=${first.id}`)
    back('http://localhost/?view=requests')
    assert.deepEqual([store.getState().view.section, store.getState().view.openRequest], ['requests', null])
  })

  it('an area address the work does not show (dismissed, or not in it) becomes the home page\'s address once the work is read', async () => {
    const dismissed = { ...LOCAL_MODEL.focusAreas[0], status: 'dismissed' as const, mergedInto: null }
    const model: WorkModel = { ...LOCAL_MODEL, focusAreas: [dismissed, ...LOCAL_MODEL.focusAreas.slice(1)] }
    for (const focus of [dismissed.id, 'fa-not-in-the-work']) {
      const { store, urls } = testStore({ href: `http://localhost/?source=sample&focus=${focus}` })
      const { source, reads } = fakeSource()
      store.getState().startWorkSource(source)
      assert.equal(store.getState().view.focusChoice, focus, 'kept while the work is read')
      reads[0].resolve(model)
      await settle()
      assert.deepEqual([store.getState().view.focusChoice, urls.at(-1)], [null, { href: 'http://localhost/?source=sample', replace: true }], focus)
      assert.equal(activePlace(store.getState().view), 'work', 'the bar marks the page shown')
    }
    // An area the work shows keeps its address.
    const { store, urls } = testStore({ href: `http://localhost/?focus=${LOCAL_MODEL.focusAreas[1].id}` })
    const { source, reads } = fakeSource()
    store.getState().startWorkSource(source)
    reads[0].resolve(model)
    await settle()
    assert.deepEqual([store.getState().view.focusChoice, urls], [LOCAL_MODEL.focusAreas[1].id, []])
  })

  it('a focus area\'s tab and sub focus live in the address on its page only: each round-trips onto a clean address; an unknown tab, empty or off an area\'s page, reads as none, and a sub focus has no tab', () => {
    const on = (details: Partial<typeof NO_PAGE_DETAILS>) => writeRoute(new URL('http://localhost/'), { section: 'work', openRequest: null, ...NO_PAGE_DETAILS, focusChoice: 'fa-viewer', ...details })
    for (const tab of AREA_TABS) {
      const written = on({ areaTab: tab })
      assert.equal(written.href, `http://localhost/?focus=fa-viewer&tab=${tab}`)
      assert.deepEqual([readRoute(written).areaTab, readRoute(written).areaSub], [tab, null], tab)
    }
    for (const sub of [VIEWER_CARD, MORE_IN_AREA]) {
      const written = on({ areaSub: sub })
      assert.equal(written.href, `http://localhost/?focus=fa-viewer&sub=${sub}`)
      assert.deepEqual([readRoute(written).areaSub, readRoute(written).areaTab], [sub, null], sub)
    }
    // A tab the list does not name, or none, reads as none; a sub focus beside a tab keeps the sub focus only.
    for (const tab of ['', 'All', 'sub-focus', 'cards', ...MONTH_ORDERS]) assert.equal(readRoute(new URL(`http://localhost/?focus=fa-viewer&tab=${tab}`)).areaTab, null, tab)
    assert.deepEqual([readRoute(new URL('http://localhost/?focus=fa-viewer&sub=')).areaSub], [null])
    const both = readRoute(new URL(`http://localhost/?focus=fa-viewer&tab=all&sub=${VIEWER_CARD}`))
    assert.deepEqual([both.areaTab, both.areaSub], [null, VIEWER_CARD])
    assert.equal(on({ areaTab: 'all', areaSub: VIEWER_CARD }).href, `http://localhost/?focus=fa-viewer&sub=${VIEWER_CARD}`)
    // Off an area's page neither is a detail of the page, nor written.
    for (const href of ['http://localhost/?tab=all&sub=sf-x', 'http://localhost/?view=requests&tab=all', 'http://localhost/?view=focus&sub=more']) {
      const route = readRoute(new URL(href))
      assert.deepEqual([route.areaTab, route.areaSub], [null, null], href)
    }
    assert.equal(writeRoute(new URL('http://localhost/'), { section: 'rules', openRequest: null, ...NO_PAGE_DETAILS, areaTab: 'all', areaSub: 'sf-x' }).href, 'http://localhost/?view=rules')
  })

  it('My Rules\' tab and its In use find words live in the address on My Rules only: each round-trips onto a clean address; In use, an unknown tab, empty or another page read as none (design pass Phase 10)', () => {
    const on = (details: Partial<typeof NO_PAGE_DETAILS>) => writeRoute(new URL('http://localhost/'), { section: 'rules', openRequest: null, ...NO_PAGE_DETAILS, ...details })
    for (const tab of RULES_TABS.filter((entry) => entry !== OPENING_RULES_TAB)) {
      const written = on({ rulesTab: tab })
      assert.equal(written.href, `http://localhost/?view=rules&tab=${tab}`)
      assert.deepEqual([readRoute(written).rulesTab, readRoute(written).areaTab], [tab, null], tab)
    }
    // In use is the tab My Rules opens on: written as none, so it has the bar's address, and its own name reads as none.
    assert.equal(on({ rulesTab: OPENING_RULES_TAB }).href, 'http://localhost/?view=rules')
    assert.equal(readRoute(new URL(`http://localhost/?view=rules&tab=${OPENING_RULES_TAB}`)).rulesTab, null)
    // A tab the list does not name, or none, reads as none; an area's tab is no tab of My Rules.
    for (const tab of ['', 'In use', 'suggested', 'rejected', ...AREA_TABS]) assert.equal(readRoute(new URL(`http://localhost/?view=rules&tab=${tab}`)).rulesTab, null, tab)
    // The find words are In use's only: written and read there, none on another tab.
    const words = on({ rulesWords: 'draft pr' })
    assert.deepEqual([words.href, readRoute(words).rulesWords, readRoute(words).requestsWords, readRoute(words).findQuery], ['http://localhost/?view=rules&q=draft+pr', 'draft pr', null, null])
    assert.equal(readRoute(new URL('http://localhost/?view=rules&q=')).rulesWords, null, 'empty words are none')
    assert.equal(readRoute(new URL(`http://localhost/?view=rules&tab=${RULES_TABS[2]}&q=draft`)).rulesWords, null)
    assert.equal(on({ rulesTab: RULES_TABS[1], rulesWords: 'draft' }).href, `http://localhost/?view=rules&tab=${RULES_TABS[1]}`)
    // Off My Rules neither is a detail of the page, nor written; an area's tab stays the area's.
    for (const href of [`http://localhost/?view=requests&tab=${RULES_TABS[1]}`, `http://localhost/?focus=fa-viewer&tab=${RULES_TABS[2]}`, 'http://localhost/?view=focus&q=sync']) {
      const route = readRoute(new URL(href))
      assert.deepEqual([route.rulesTab, route.rulesWords], [null, null], href)
    }
    assert.equal(writeRoute(new URL('http://localhost/'), { section: 'requests', openRequest: null, ...NO_PAGE_DETAILS, rulesTab: RULES_TABS[1], rulesWords: 'x' }).href, 'http://localhost/?view=requests')
    assert.equal(readRoute(new URL(`http://localhost/?focus=fa-viewer&tab=${AREA_TABS[0]}`)).areaTab, AREA_TABS[0])
  })

  it('a tab of My Rules is a history entry that leaves the window where it is; In use\'s words replace the entry; another page drops both, and Back brings each back', () => {
    const [, suggestions, dismissed] = RULES_TABS
    const { store, urls, back } = testStore({ href: 'http://localhost/?source=sample&view=rules' })
    const asked = store.getState().view.scrollAsk?.sequence
    store.getState().setRulesWords('draft')
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&view=rules&q=draft', replace: true }, 'each word replaces the entry')
    store.getState().showRulesTab(suggestions)
    assert.deepEqual(urls.at(-1), { href: `http://localhost/?source=sample&view=rules&tab=${suggestions}`, replace: false })
    assert.deepEqual([store.getState().view.rulesTab, store.getState().view.rulesWords, store.getState().view.scrollAsk?.sequence], [suggestions, null, asked], 'a tab drops In use\'s words and asks for no scroll')
    store.getState().showRulesTab(dismissed)
    store.getState().showRulesTab(OPENING_RULES_TAB)
    assert.deepEqual([urls.at(-1)?.href, store.getState().view.rulesTab], ['http://localhost/?source=sample&view=rules', null], 'In use has the bar\'s address')
    // With an element, the tab scrolls to it once drawn (an approved rule's "Show it").
    store.getState().showRulesTab(OPENING_RULES_TAB, { elementId: 'rule-autonomy' })
    assert.deepEqual(store.getState().view.scrollAsk?.target, { to: 'element', elementId: 'rule-autonomy' })
    // Another page drops the tab; Back brings it back, and Back again In use's words.
    store.getState().goToPage('requests')
    assert.equal(store.getState().view.rulesTab, null)
    back(`http://localhost/?source=sample&view=rules&tab=${dismissed}`)
    assert.deepEqual([store.getState().view.section, store.getState().view.rulesTab], ['rules', dismissed])
    back('http://localhost/?source=sample&view=rules&q=draft')
    assert.deepEqual([store.getState().view.rulesTab, store.getState().view.rulesWords], [null, 'draft'])
    store.getState().setRulesWords('')
    assert.equal(urls.at(-1)?.href, 'http://localhost/?source=sample&view=rules', 'clearing the box clears the address')
    // From another page a tab opens My Rules on it, from its top.
    store.getState().goToFocus('fa-sync')
    store.getState().showRulesTab(dismissed)
    assert.deepEqual([urls.at(-1)?.href, store.getState().view.focusChoice, store.getState().view.scrollAsk?.target], [`http://localhost/?source=sample&view=rules&tab=${dismissed}`, null, { to: 'top' }])
  })

  it('an area\'s tab is a history entry that leaves the window where it is, a sub focus one that opens from its top; another area drops both, and Back brings each back', () => {
    const { store, urls, back } = testStore({ href: 'http://localhost/?source=sample&focus=fa-viewer' })
    const asked = store.getState().view.scrollAsk?.sequence
    store.getState().showAreaTab('all')
    assert.deepEqual(urls.at(-1), { href: 'http://localhost/?source=sample&focus=fa-viewer&tab=all', replace: false })
    assert.equal(store.getState().view.scrollAsk?.sequence, asked, 'a tab asks for no scroll')
    store.getState().showSubFocus(VIEWER_CARD)
    assert.deepEqual(urls.at(-1), { href: `http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}`, replace: false })
    assert.deepEqual([store.getState().view.areaTab, store.getState().view.scrollAsk?.target], [null, { to: 'top' }])
    // A request opened from the sub focus keeps it in the address; Back goes back to the sub focus.
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    assert.equal(urls.at(-1)?.href, `http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}&request=${LOCAL_MODEL.requests[0].id}`)
    back(`http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}`)
    assert.deepEqual([store.getState().view.openRequest, store.getState().view.areaSub], [null, VIEWER_CARD])
    store.getState().goToFocus('fa-sync')
    assert.deepEqual([store.getState().view.areaTab, store.getState().view.areaSub, urls.at(-1)?.href], [null, null, 'http://localhost/?source=sample&focus=fa-sync'])
    back(`http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}`, 640)
    assert.deepEqual([store.getState().view.focusChoice, store.getState().view.areaSub, store.getState().view.scrollAsk?.target], ['fa-viewer', VIEWER_CARD, { to: 'position', y: 640 }])
    back('http://localhost/?source=sample&focus=fa-viewer&tab=all')
    assert.deepEqual([store.getState().view.areaTab, store.getState().view.areaSub], ['all', null])
  })

  it('once the work is read, a sub focus the area shows no card for, an empty More or a tab on an area that opens to its list is rewritten in place to the area', async () => {
    const small = LOCAL_MODEL.focusAreas.find((area) => area.id === 'fa-viewer')!.subFocuses!.find((subFocus) => subFocus.id !== VIEWER_CARD && !areaShown('fa-viewer', LOCAL_MODEL.focusAreas, LOCAL_MODEL.requests, null, null).requests.cards.some((card) => card.subFocus.id === subFocus.id))!.id
    const moreEmpty: WorkModel = { ...LOCAL_MODEL, requests: LOCAL_MODEL.requests.filter((request) => !(request.focusAreaId === 'fa-viewer' && areaShown('fa-viewer', LOCAL_MODEL.focusAreas, LOCAL_MODEL.requests, null, null).requests.more.includes(request))) }
    const cases: [string, WorkModel, string][] = [
      ['sf-not-in-the-work', LOCAL_MODEL, 'fa-viewer'],
      [small, LOCAL_MODEL, 'fa-viewer'],
      [MORE_IN_AREA, moreEmpty, 'fa-viewer'],
    ]
    for (const [sub, model, focus] of cases) {
      const { store, urls } = testStore({ href: `http://localhost/?source=sample&focus=${focus}&sub=${sub}` })
      const { source, reads } = fakeSource()
      store.getState().startWorkSource(source)
      assert.equal(store.getState().view.areaSub, sub, 'kept while the work is read')
      reads[0].resolve(model)
      await settle()
      assert.deepEqual([store.getState().view.areaSub, urls.at(-1)], [null, { href: `http://localhost/?source=sample&focus=${focus}`, replace: true }], sub)
    }
    // A tab on an area that opens to its list (Cloud sync holds one request), and on Other, which has no sub focuses.
    for (const focus of ['fa-sync', OTHER_FOCUS_AREA_ID]) {
      const { store, urls } = testStore({ href: `http://localhost/?focus=${focus}&tab=all` })
      const { source, reads } = fakeSource()
      store.getState().startWorkSource(source)
      reads[0].resolve(LOCAL_MODEL)
      await settle()
      assert.deepEqual([store.getState().view.areaTab, urls.at(-1)], [null, { href: `http://localhost/?focus=${focus}`, replace: true }], focus)
    }
    // A card's sub focus, More while it holds requests, and the tab on an area with cards keep their address.
    for (const detail of [`sub=${VIEWER_CARD}`, `sub=${MORE_IN_AREA}`, 'tab=all']) {
      const { store, urls } = testStore({ href: `http://localhost/?focus=fa-viewer&${detail}` })
      const { source, reads } = fakeSource()
      store.getState().startWorkSource(source)
      reads[0].resolve(LOCAL_MODEL)
      await settle()
      assert.deepEqual(urls, [], detail)
    }
  })

  it('a merge whose new home is a card opens it in the same history entry: the merged sub focus\'s entry becomes the area\'s, then the card\'s, and nothing is added', async () => {
    // Three cards: the sample's Viewer with its third sub focus given a second request (r9, ungrouped in the sample).
    const viewer = LOCAL_MODEL.focusAreas.find((area) => area.id === 'fa-viewer')!
    const [first, second, third] = viewer.subFocuses!
    const threeCards: WorkModel = { ...LOCAL_MODEL, requests: LOCAL_MODEL.requests.map((request) => request.id === 'r9' ? { ...request, subFocusId: third.id } : request) }
    assert.equal(areaShown('fa-viewer', threeCards.focusAreas, threeCards.requests, null, null).requests.cards.length, 3)
    // The second merged into the first: its requests are the first's, and it is gone.
    const merged: WorkModel = {
      ...threeCards,
      focusAreas: threeCards.focusAreas.map((area) => area.id === 'fa-viewer' ? { ...area, subFocuses: area.subFocuses!.filter((subFocus) => subFocus.id !== second.id) } : area),
      requests: threeCards.requests.map((request) => request.subFocusId === second.id ? { ...request, subFocusId: first.id } : request),
    }
    const { store, urls } = testStore({ href: `http://localhost/?source=sample&focus=fa-viewer&sub=${second.id}` })
    const { source, reads, feed } = fakeSource()
    store.getState().startWorkSource(source)
    reads[0].resolve(threeCards)
    await settle()
    assert.deepEqual(urls, [], 'the second card\'s page is shown')
    // What the page does once the merge is saved: the model arrives (the merged one has no card), then its new home opens.
    feed.onModel(merged)
    store.getState().showSubFocus(first.id, { replace: true })
    assert.deepEqual(urls, [
      { href: 'http://localhost/?source=sample&focus=fa-viewer', replace: true },
      { href: `http://localhost/?source=sample&focus=fa-viewer&sub=${first.id}`, replace: true },
    ])
    assert.equal(store.getState().view.areaSub, first.id)
  })

  it('an area\'s list keeps its status, closed choice and find words in the address, as Requests\' list does: each round-trips onto a clean address, and an unknown or empty value reads as none', () => {
    const on = (details: Partial<typeof NO_PAGE_DETAILS>) => writeRoute(new URL('http://localhost/'), { section: 'work', openRequest: null, ...NO_PAGE_DETAILS, focusChoice: 'fa-viewer', ...details })
    for (const group of CARD_GROUPS) {
      const written = on({ areaSub: VIEWER_CARD, requestsStatus: group.id })
      assert.equal(written.href, `http://localhost/?focus=fa-viewer&status=${group.id}&sub=${VIEWER_CARD}`)
      assert.deepEqual([readRoute(written).requestsStatus, readRoute(written).areaSub], [group.id, VIEWER_CARD], group.id)
    }
    const [allRequests] = AREA_TABS
    const chosen = on({ areaTab: allRequests, requestsStatus: 'idle', requestsClosed: true, requestsWords: 'live' })
    assert.equal(chosen.href, `http://localhost/?focus=fa-viewer&status=idle&closed=1&q=live&tab=${allRequests}`)
    const read = readRoute(chosen)
    assert.deepEqual([read.areaTab, read.requestsStatus, read.requestsClosed, read.requestsWords, read.requestsArea, read.requestsBy], [allRequests, 'idle', true, 'live', null, null])
    // A status no list names, a closed flag that is not 1 and empty words read as none; an area or a grouping is never one.
    const unknown = readRoute(new URL('http://localhost/?focus=fa-viewer&status=parked&closed=yes&q=&area=fa-sync&by=agent'))
    assert.deepEqual([unknown.requestsStatus, unknown.requestsClosed, unknown.requestsWords, unknown.requestsArea, unknown.requestsBy], [null, false, null, null, null])
    assert.equal(on({ requestsArea: 'fa-sync', requestsBy: 'agent', requestsStatus: 'idle' }).href, 'http://localhost/?focus=fa-viewer&status=idle')
  })

  it('on an area\'s list each word replaces the entry and a status or the closed choice is a history entry that leaves the window where it is; a tab or a sub focus opens its list with none; Back from a request brings them back', () => {
    const { store, urls, back } = testStore({ href: `http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}` })
    const asked = store.getState().view.scrollAsk?.sequence
    store.getState().setRequestsWords('li')
    store.getState().setRequestsWords('live')
    assert.deepEqual(urls.slice(-2), [
      { href: `http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}&q=li`, replace: true },
      { href: `http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}&q=live`, replace: true },
    ])
    store.getState().showAreaList({ status: 'idle' })
    store.getState().showAreaList({ closed: true })
    // A detail joins the address after those already in it.
    const chosen = `http://localhost/?source=sample&focus=fa-viewer&sub=${VIEWER_CARD}&q=live&status=idle&closed=1`
    assert.deepEqual(urls.slice(-2).map((url) => url.replace), [false, false])
    assert.equal(urls.at(-1)?.href, chosen)
    assert.equal(store.getState().view.scrollAsk?.sequence, asked, 'a choice asks for no scroll')
    // A request opened over the list keeps them; Back from it brings the list back with them.
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    assert.equal(urls.at(-1)?.href, `${chosen}&request=${LOCAL_MODEL.requests[0].id}`)
    back(chosen)
    const restored = store.getState().view
    assert.deepEqual([restored.openRequest, restored.areaSub, restored.requestsStatus, restored.requestsClosed, restored.requestsWords], [null, VIEWER_CARD, 'idle', true, 'live'])
    // All requests and another sub focus open their own list with none of them.
    const [allRequests] = AREA_TABS
    store.getState().showAreaTab(allRequests)
    assert.equal(urls.at(-1)?.href, `http://localhost/?source=sample&focus=fa-viewer&tab=${allRequests}`)
    store.getState().showAreaList({ status: 'working' })
    store.getState().showSubFocus(MORE_IN_AREA)
    assert.equal(urls.at(-1)?.href, `http://localhost/?source=sample&focus=fa-viewer&sub=${MORE_IN_AREA}`)
    assert.deepEqual([store.getState().view.requestsStatus, store.getState().view.requestsWords], [null, null])
  })

  it('once the work is read, an area\'s list choices where its page shows no list (its cards, an empty area) leave the address, and a sub focus rewritten to the area takes its choices with it', async () => {
    const read = async (href: string, model: WorkModel = LOCAL_MODEL) => {
      const { store, urls } = testStore({ href })
      const { source, reads } = fakeSource()
      store.getState().startWorkSource(source)
      reads[0].resolve(model)
      await settle()
      return { view: store.getState().view, urls }
    }
    const cards = await read('http://localhost/?focus=fa-viewer&status=idle&q=live')
    assert.deepEqual([cards.view.requestsStatus, cards.view.requestsWords, cards.urls], [null, null, [{ href: 'http://localhost/?focus=fa-viewer', replace: true }]])
    const gone = await read('http://localhost/?focus=fa-viewer&status=idle&sub=sf-not-in-the-work')
    assert.deepEqual([gone.view.areaSub, gone.view.requestsStatus, gone.urls], [null, null, [{ href: 'http://localhost/?focus=fa-viewer', replace: true }]])
    const emptyArea = LOCAL_MODEL.focusAreas.find((area) => !LOCAL_MODEL.requests.some((request) => request.focusAreaId === area.id) && area.status === 'kept')!
    const empty = await read(`http://localhost/?focus=${emptyArea.id}&closed=1`)
    assert.deepEqual([empty.view.requestsClosed, empty.urls], [false, [{ href: `http://localhost/?focus=${emptyArea.id}`, replace: true }]])
    // A list keeps them: a sub focus page, All requests, an area that opens to its list, Other.
    const [allRequests] = AREA_TABS
    for (const href of [`http://localhost/?focus=fa-viewer&status=idle&sub=${VIEWER_CARD}`, `http://localhost/?focus=fa-viewer&status=idle&tab=${allRequests}`,
      'http://localhost/?focus=fa-sync&status=idle&closed=1&q=sync', `http://localhost/?focus=${OTHER_FOCUS_AREA_ID}&q=x`]) {
      assert.deepEqual((await read(href)).urls, [], href)
    }
  })

  it('opening a focus area closes the drawer', () => {
    const { store } = testStore()
    store.getState().openRequestPage(LOCAL_MODEL.requests[0])
    store.getState().goToFocus('fa-sync')
    assert.equal(store.getState().view.openRequest, null)
  })
})

describe('display preferences', () => {
  it('saves only how the person likes to see My Work, and reads it back next visit', () => {
    const storage = memoryStorage()
    const first = testStore({ storage }).store
    first.getState().setSort('progress')
    first.getState().setFocusArtwork('off')
    first.getState().goToPage('rules')
    const saved = JSON.parse(storage.items.get('claude-mem:my-work:preferences')!)
    assert.deepEqual(saved.state, { sort: 'progress', focusArtwork: 'off' }, 'the theme is saved apart, for My Work and Memory alike')
    const next = testStore({ storage }).store.getState().view
    assert.deepEqual([next.sort, next.focusArtwork, next.section], ['progress', 'off', 'feed'])
  })

  it('leaves unknown saved values at their defaults, drops the old board\'s view and filter, and starts the theme from ?theme=', () => {
    const storage = memoryStorage({ 'claude-mem:my-work:preferences': JSON.stringify({ version: 1, state: { dark: false, theme: 'sepia', listView: 'team', filter: 'mine', sort: 7, focusArtwork: 'animated' } }) })
    const view = testStore({ storage, href: 'http://localhost/?theme=dark' }).store.getState().view
    assert.deepEqual([themeChoiceInUse(view), view.sort, view.focusArtwork], ['dark', 'attention', 'compact'])
    assert.deepEqual(['listView', 'filter'].filter((field) => field in view), [], 'fields this version no longer has are dropped')
    assert.equal(themeChoiceInUse(testStore({ storage }).store.getState().view), 'system', 'an unknown saved theme falls back to the system')
    assert.equal(themeChoiceInUse(testStore({ storage, href: 'http://localhost/?theme=sepia' }).store.getState().view), 'system', 'an unknown ?theme= is ignored')
  })

  it('drops preferences saved by a version it cannot migrate, as the pre-paint script does', () => {
    for (const version of [OLDEST_MIGRATED_PREFERENCES_VERSION - 1, PREFERENCES_VERSION + 1]) {
      const storage = memoryStorage({ [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version, state: { theme: 'dark', sort: 'started' } }) })
      const view = testStore({ storage }).store.getState().view
      assert.deepEqual([view.theme, view.sort], ['system', 'attention'], `version ${version}`)
    }
  })

  it('opens Compact for a browser whose version-1 save held the old default, Full; a choice of Full after that stays Full', () => {
    // 15.19.0 saved 'full' on every visit, as if chosen (persist writes after every state change). Its other choices stay.
    const storage = memoryStorage({ [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 1, state: { listView: 'list', filter: 'working', sort: 'started', focusArtwork: 'full', theme: 'dark' } }) })
    const first = testStore({ storage }).store
    const view = first.getState().view
    assert.deepEqual([view.focusArtwork, view.sort, view.theme], ['compact', 'started', 'dark'])
    assert.equal(JSON.parse(storage.items.get(PREFERENCES_STORAGE_KEY)!).version, PREFERENCES_VERSION, 'the migrated choices are saved in this version')
    first.getState().setFocusArtwork('full')
    for (const reload of [1, 2]) assert.equal(testStore({ storage }).store.getState().view.focusArtwork, 'full', `a chosen Full survives reload ${reload}`)
    // A version-1 save that chose Off or Compact keeps it: only the old default is not a choice.
    const off = memoryStorage({ [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: 1, state: { focusArtwork: 'off' } }) })
    assert.equal(testStore({ storage: off }).store.getState().view.focusArtwork, 'off')
  })

  it('G8: the theme is one saved choice; ?theme= wins for the visit, and choosing one in the menu saves it and drops ?theme=', () => {
    const storage = memoryStorage()
    const saved = () => storage.items.get(THEME_CHOICE_STORAGE_KEY) ?? null
    const first = testStore({ storage })
    assert.equal(themeChoiceInUse(first.store.getState().view), 'system', 'nothing saved: follow the system')
    first.store.getState().setTheme('dark')
    assert.equal(saved(), 'dark')
    assert.deepEqual(first.urls, [], 'no ?theme= in the address, so nothing to rewrite')
    assert.equal(themeChoiceInUse(testStore({ storage }).store.getState().view), 'dark', 'the saved choice comes back next visit')
    const visit = testStore({ storage, href: 'http://localhost/?view=rules&theme=light' })
    assert.equal(themeChoiceInUse(visit.store.getState().view), 'light', 'the address wins over the saved choice')
    // persist saves the preferences on every state change, so the claim holds only if it survives unrelated ones.
    visit.store.getState().setSort('started')
    visit.store.getState().setShowSpec(true)
    visit.store.getState().goToPage('feed')
    assert.equal(saved(), 'dark', 'an address theme is never saved, even after other changes are')
    assert.equal(JSON.parse(storage.items.get('claude-mem:my-work:preferences')!).state.sort, 'started', 'the other change was saved')
    assert.equal(themeChoiceInUse(visit.store.getState().view), 'light', 'the address still wins for the rest of this visit')
    assert.equal(themeChoiceInUse(testStore({ storage }).store.getState().view), 'dark', 'the next plain visit has the person’s own choice')
    visit.store.getState().setTheme('system')
    assert.deepEqual(visit.urls.at(-1), { href: 'http://localhost/', replace: true })
    assert.equal(saved(), 'system')
    assert.equal(themeChoiceInUse(visit.store.getState().view), 'system', 'a choice in the menu replaces the address theme')
  })

  it('Phase 11: the theme is saved under the key Memory reads, never in the display preferences', () => {
    const storage = memoryStorage()
    const { store } = testStore({ storage })
    assert.equal(storage.items.get(THEME_CHOICE_STORAGE_KEY), undefined, 'starting writes nothing: the key stays empty until a choice')
    store.getState().setTheme('dark')
    store.getState().setSort('started')
    assert.equal(storage.items.get(THEME_CHOICE_STORAGE_KEY), 'dark')
    assert.equal('theme' in JSON.parse(storage.items.get(PREFERENCES_STORAGE_KEY)!).state, false)
    // A choice Memory saved is My Work's on its next load.
    storage.items.set(THEME_CHOICE_STORAGE_KEY, 'light')
    assert.equal(themeChoiceInUse(testStore({ storage }).store.getState().view), 'light')
  })

  it('Phase 11: moves the theme it saved in the display preferences to the shared key once, when that key is empty', () => {
    const storage = memoryStorage({ [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: PREFERENCES_VERSION, state: { sort: 'started', focusArtwork: 'off', theme: 'dark' } }) })
    const first = testStore({ storage }).store
    assert.deepEqual([first.getState().view.theme, storage.items.get(THEME_CHOICE_STORAGE_KEY)], ['dark', 'dark'], 'moved, so Memory has it too')
    // The next save of the preferences leaves the old theme out, so it is never read from there again.
    first.getState().setSort('progress')
    assert.deepEqual(JSON.parse(storage.items.get(PREFERENCES_STORAGE_KEY)!).state, { sort: 'progress', focusArtwork: 'off' })
    // Read once: a choice made in Memory afterwards wins, the old value no longer being anywhere to win over it.
    storage.items.set(THEME_CHOICE_STORAGE_KEY, 'system')
    assert.equal(testStore({ storage }).store.getState().view.theme, 'system')
    // Every version the store migrates holds the theme in the same meaning; any other version is not read.
    for (let version = OLDEST_MIGRATED_PREFERENCES_VERSION; version <= PREFERENCES_VERSION; version++) {
      const old = memoryStorage({ [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version, state: { theme: 'light' } }) })
      assert.deepEqual([testStore({ storage: old }).store.getState().view.theme, old.items.get(THEME_CHOICE_STORAGE_KEY)], ['light', 'light'], `version ${version}`)
    }
    for (const version of [OLDEST_MIGRATED_PREFERENCES_VERSION - 1, PREFERENCES_VERSION + 1]) {
      const unread = memoryStorage({ [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version, state: { theme: 'light' } }) })
      assert.deepEqual([testStore({ storage: unread }).store.getState().view.theme, unread.items.get(THEME_CHOICE_STORAGE_KEY)], ['system', undefined], `version ${version}`)
    }
  })

  it('Phase 11: the shared key wins over a theme the display preferences still hold, and is left as it is', () => {
    const storage = memoryStorage({
      [THEME_CHOICE_STORAGE_KEY]: 'light',
      [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: PREFERENCES_VERSION, state: { theme: 'dark' } }),
    })
    assert.equal(testStore({ storage }).store.getState().view.theme, 'light')
    assert.equal(storage.items.get(THEME_CHOICE_STORAGE_KEY), 'light')
    // A value in the shared key that is not a choice counts as none saved: the old preference is moved over it.
    const unknown = memoryStorage({ [THEME_CHOICE_STORAGE_KEY]: 'sepia', [PREFERENCES_STORAGE_KEY]: JSON.stringify({ version: PREFERENCES_VERSION, state: { theme: 'dark' } }) })
    assert.deepEqual([testStore({ storage: unknown }).store.getState().view.theme, unknown.items.get(THEME_CHOICE_STORAGE_KEY)], ['dark', 'dark'])
  })

  it('keeps existing preferences when artwork density is absent and remembers turning artwork off', () => {
    const storage = memoryStorage({ 'claude-mem:my-work:preferences': JSON.stringify({ version: 1, state: { listView: 'list', filter: 'working', sort: 'started' } }) })
    const first = testStore({ storage }).store
    // No saved density: the default, compact (page-01); the other saved choices stay.
    assert.deepEqual([first.getState().view.sort, first.getState().view.focusArtwork], ['started', 'compact'])
    first.getState().setFocusArtwork('off')
    const next = testStore({ storage }).store.getState().view
    assert.deepEqual([next.sort, next.focusArtwork], ['started', 'off'])
  })
})

describe('My Rules saves', () => {
  // A change's record names the tab it was made on (its receipt shows there only); these are made on Suggestions.
  const [, SUGGESTIONS_RULES_TAB] = RULES_TABS
  const rule: OwnerRule = {
    id: 'rule', scopeId: 'everywhere', setBy: 'learned', when: '', then: 'Use real data.', quotes: [],
    timesSeen: 2, latestAt: 'Today', latestDaysAgo: 0, source: 'request-progress', status: 'suggested', records: [],
  }
  const modelWith = (rules: OwnerRule[]): WorkModel => ({ ...LOCAL_MODEL, rules })

  it('runs one save at a time and keeps the receipt for the version saved', async () => {
    const { store } = testStore()
    const saves: ReturnType<typeof deferred<RuleSaveResult>>[] = []
    const { source, feed } = fakeSource({ saveRuleChange: () => { const save = deferred<RuleSaveResult>(); saves.push(save); return save.promise } })
    store.getState().startWorkSource(source)
    feed.onModel(modelWith([rule]))
    const describe = () => ({ decision: { ruleId: 'rule', decision: 'approved' as const }, change: { text: 'Approved', ruleId: 'rule', undo: { action: 'restore-suggestion' as const, ruleId: 'rule' }, madeOnTab: SUGGESTIONS_RULES_TAB } })
    const first = store.getState().runRuleSave({ action: 'approve', ruleId: 'rule' }, describe)
    assert.equal(await store.getState().runRuleSave({ action: 'approve', ruleId: 'rule' }, describe), null)
    assert.equal(saves.length, 1)
    const approved = { ...rule, setBy: 'approved' as const, status: 'on' as const }
    saves[0].resolve({ model: modelWith([approved]), savedRuleId: 'rule' })
    await first
    const { rules } = store.getState()
    assert.equal(rules.saving, false)
    assert.equal(rules.savedDecisions.rule.decision, 'approved')
    assert.deepEqual(rules.changedIds, ['rule'])
    assert.equal(rules.history.at(-1)?.text, 'Approved')
  })

  it('a decision with no receipt of its own records its version, and marks an approved rule as changed in the file preview only', async () => {
    const { store } = testStore()
    const approved = { ...rule, setBy: 'approved' as const, status: 'on' as const }
    const other = { ...rule, id: 'other' }
    const answers = [modelWith([approved, other]), modelWith([approved, { ...other, status: 'dismissed' as const }])]
    const { source, feed } = fakeSource({ saveRuleChange: async () => ({ model: answers.shift()!, savedRuleId: null }) })
    store.getState().startWorkSource(source)
    feed.onModel(modelWith([rule, other]))
    await store.getState().runRuleSave({ action: 'approve', ruleId: 'rule' }, () => ({ decision: { ruleId: 'rule', decision: 'approved' }, change: null }))
    await store.getState().runRuleSave({ action: 'dismiss', ruleId: 'other' }, () => ({ decision: { ruleId: 'other', decision: 'rejected' }, change: null }))
    const { rules } = store.getState()
    assert.deepEqual(Object.keys(rules.savedDecisions), ['rule', 'other'], 'kept in the order decided')
    assert.deepEqual([rules.savedDecisions.rule.decision, rules.savedDecisions.other.decision], ['approved', 'rejected'])
    assert.deepEqual([rules.changedIds, rules.history.length], [['rule'], 0])
  })

  it('refuses Undo once the rule changed since the save, and undoes it while it has not', async () => {
    const { store } = testStore()
    const approved = { ...rule, setBy: 'approved' as const, status: 'on' as const }
    const answers = [modelWith([approved]), modelWith([rule])]
    const { source, feed } = fakeSource({ saveRuleChange: async () => ({ model: answers.shift()!, savedRuleId: 'rule' }) })
    store.getState().startWorkSource(source)
    feed.onModel(modelWith([rule]))
    await store.getState().runRuleSave({ action: 'approve', ruleId: 'rule' }, () => ({ decision: { ruleId: 'rule', decision: 'approved' }, change: { text: 'Approved', ruleId: 'rule', undo: { action: 'restore-suggestion', ruleId: 'rule' }, madeOnTab: SUGGESTIONS_RULES_TAB } }))
    feed.onModel(modelWith([{ ...approved, then: 'A newer edit.' }]))
    await store.getState().undoLastRuleChange()
    assert.match(store.getState().rules.saveError ?? '', /changed since your edit/)
    assert.equal(store.getState().rules.history.length, 1)
    feed.onModel(modelWith([approved]))
    await store.getState().undoLastRuleChange()
    assert.equal(store.getState().rules.history.length, 0)
    assert.equal(store.getState().rules.savedDecisions.rule, undefined)
  })
})

describe('My Focus saves', () => {
  /** The screen these saves are made from (the place useFocusChanges gives a real screen). */
  const TEST_PLACE = 'test-screen'
  const applyHere = (store: ReturnType<typeof testStore>['store'], change: FocusChange, record: FocusChangeRecord | null) =>
    store.getState().applyFocusChange(change, record, { words: record ?? { text: change.action, undo: null }, place: TEST_PLACE })

  it('keeps a later focus edit when Undo refers to an older saved version', async () => {
    const { store } = testStore()
    const area = LOCAL_MODEL.focusAreas[0]
    const saved = { ...LOCAL_MODEL, focusAreas: [{ ...area, name: 'Saved name' }] }
    const sent: string[] = []
    const { source, feed } = fakeSource({ saveFocusChange: async change => { sent.push(change.action); return saved } })
    const stop = store.getState().startWorkSource(source)
    try {
      feed.onModel({ ...LOCAL_MODEL, focusAreas: [area] })
      await applyHere(store, { action: 'rename', focusAreaId: area.id, name: 'Saved name' }, {
        text: 'Renamed', undo: [{ action: 'rename', focusAreaId: area.id, name: area.name }],
      })
      feed.onModel({ ...saved, focusAreas: [{ ...area, name: 'Newer edit from another tab' }] })
      assert.equal(await store.getState().undoLastFocusChange(TEST_PLACE), false)
      assert.deepEqual(sent, ['rename'])
      assert.match(store.getState().focus.failed?.reason ?? '', /changed since your edit/)
      assert.equal(store.getState().focus.history.length, 1)
    } finally { stop() }
  })

  it('refuses an old request placement Undo after the request moves again', async () => {
    const { store } = testStore()
    const request = LOCAL_MODEL.requests[0]
    const saved = { ...LOCAL_MODEL, requests: [{ ...request, focusAreaId: 'area-b' }] }
    const sent: string[] = []
    const { source, feed } = fakeSource({ saveFocusChange: async change => { sent.push(change.action); return saved } })
    const stop = store.getState().startWorkSource(source)
    try {
      feed.onModel({ ...LOCAL_MODEL, requests: [{ ...request, focusAreaId: 'area-a' }] })
      await applyHere(store, { action: 'move-request', requestId: request.id, focusAreaId: 'area-b' }, {
        text: 'Moved', undo: [{ action: 'move-request', requestId: request.id, focusAreaId: 'area-a' }],
      })
      feed.onModel({ ...saved, requests: [{ ...request, focusAreaId: 'area-c' }] })
      assert.equal(await store.getState().undoLastFocusChange(TEST_PLACE), false)
      assert.deepEqual(sent, ['move-request'])
    } finally { stop() }
  })

  it('refuses an old order Undo after another area is kept', async () => {
    const { store } = testStore()
    const area = { ...LOCAL_MODEL.focusAreas[0], status: 'kept' as const, mergedInto: null }
    const saved = { ...LOCAL_MODEL, focusAreas: [area] }
    const sent: string[] = []
    const { source, feed } = fakeSource({ saveFocusChange: async change => { sent.push(change.action); return saved } })
    const stop = store.getState().startWorkSource(source)
    try {
      feed.onModel(saved)
      await applyHere(store, { action: 'reorder', focusAreaIds: [area.id] }, {
        text: 'Reordered', undo: [{ action: 'reorder', focusAreaIds: [area.id] }],
      })
      feed.onModel({ ...saved, focusAreas: [area, { ...area, id: 'new-area' }] })
      assert.equal(await store.getState().undoLastFocusChange(TEST_PLACE), false)
      assert.deepEqual(sent, ['reorder'])
    } finally { stop() }
  })

  it('runs one change at a time, keeps it for Undo, and undoes it', async () => {
    const { store } = testStore()
    const area = LOCAL_MODEL.focusAreas[0]
    const sent: string[] = []
    const changes: FocusChange[] = []
    const gate = deferred<WorkModel>()
    const { source, feed } = fakeSource({ saveFocusChange: (change) => { sent.push(change.action); changes.push(change); return sent.length === 1 ? gate.promise : Promise.resolve(LOCAL_MODEL) } })
    store.getState().startWorkSource(source)
    feed.onModel(LOCAL_MODEL)
    const first = applyHere(store, { action: 'keep', focusAreaId: area.id }, { text: 'Kept A', undo: [{ action: 'restore-suggestion', focusAreaId: area.id }] })
    assert.equal(await applyHere(store, { action: 'dismiss', focusAreaId: area.id }, null), false)
    gate.resolve(LOCAL_MODEL)
    assert.equal(await first, true)
    assert.equal(store.getState().focus.history.at(-1)?.text, 'Kept A')
    assert.equal(await store.getState().undoLastFocusChange(TEST_PLACE), true)
    assert.deepEqual(sent, ['keep', 'restore-suggestion'])
    assert.equal(changes[1].expectedVersion, focusChangeVersion(changes[1], LOCAL_MODEL.focusAreas, LOCAL_MODEL.requests))
    assert.equal(store.getState().focus.history.length, 0)
  })

  it('allows Undo after unrelated activity and continues only unfinished merge steps', async () => {
    const { store } = testStore()
    const area = { ...LOCAL_MODEL.focusAreas[0], source: 'seed' as const, status: 'kept' as const }
    const merged = { ...LOCAL_MODEL, focusAreas: [{ ...area, mergedInto: 'target' }] }
    const restored = { ...LOCAL_MODEL, focusAreas: [{ ...area, mergedInto: null, status: 'suggested' as const }] }
    const sent: string[] = []
    const { source, feed } = fakeSource({ saveFocusChange: async change => {
      sent.push(change.action)
      if (sent.length === 1) return merged
      if (sent.length === 2) return restored
      if (sent.length === 3) throw new Error('Save failed')
      return { ...restored, focusAreas: [area] }
    } })
    const stop = store.getState().startWorkSource(source)
    try {
      feed.onModel({ ...LOCAL_MODEL, focusAreas: [area] })
      await applyHere(store, { action: 'merge', focusAreaId: area.id, intoFocusAreaId: 'target' }, {
        text: 'Merged', undo: [{ action: 'restore-suggestion', focusAreaId: area.id }, { action: 'keep', focusAreaId: area.id }],
      })
      feed.onModel({ ...merged, focusAreas: [{ ...merged.focusAreas[0], latestAt: 'Now', timesAsked: 100 }, { ...area, id: 'unrelated', name: 'Another area' }] })
      assert.equal(await store.getState().undoLastFocusChange(TEST_PLACE), false)
      assert.deepEqual(sent, ['merge', 'restore-suggestion', 'keep'])
      assert.equal(await store.getState().undoLastFocusChange(TEST_PLACE), true)
      assert.deepEqual(sent, ['merge', 'restore-suggestion', 'keep', 'keep'])
      assert.equal(store.getState().focus.history.length, 0)
    } finally { stop() }
  })

  it('stops a merge Undo if a newer decision arrives between its writes', async () => {
    const { store } = testStore()
    const area = { ...LOCAL_MODEL.focusAreas[0], source: 'seed' as const, status: 'kept' as const }
    const merged = { ...LOCAL_MODEL, focusAreas: [{ ...area, mergedInto: 'target' }] }
    const restored = { ...LOCAL_MODEL, focusAreas: [{ ...area, mergedInto: null, status: 'suggested' as const }] }
    const newer = { ...LOCAL_MODEL, focusAreas: [{ ...area, mergedInto: null, status: 'done' as const }] }
    const gate = deferred<WorkModel>()
    const sent: string[] = []
    const { source, feed } = fakeSource({
      loadWorkModel: async () => newer,
      saveFocusChange: async change => { sent.push(change.action); return sent.length === 1 ? merged : gate.promise },
    })
    const stop = store.getState().startWorkSource(source)
    try {
      feed.onModel({ ...LOCAL_MODEL, focusAreas: [area] })
      await applyHere(store, { action: 'merge', focusAreaId: area.id, intoFocusAreaId: 'target' }, {
        text: 'Merged', undo: [{ action: 'restore-suggestion', focusAreaId: area.id }, { action: 'keep', focusAreaId: area.id }],
      })
      const undo = store.getState().undoLastFocusChange(TEST_PLACE)
      feed.onModel(newer)
      gate.resolve(restored)
      assert.equal(await undo, false)
      assert.deepEqual(sent, ['merge', 'restore-suggestion'])
      assert.match(store.getState().focus.failed?.reason ?? '', /changed since your edit/)
    } finally { stop() }
  })

  // Phase 6 fix Q-M1: one record of the failed save, with what it was, its words and the screen that made it.
  it('keeps the save that failed with its words and the screen that made it; only that screen forgets it, and the next save replaces it', async () => {
    const { store } = testStore()
    const area = LOCAL_MODEL.focusAreas[0]
    const sent: string[] = []
    const { source, feed } = fakeSource({ saveFocusChange: async change => {
      sent.push(change.action)
      if (sent.length === 1) throw new Error('SQLITE_BUSY: database is locked')
      return LOCAL_MODEL
    } })
    const stop = store.getState().startWorkSource(source)
    try {
      feed.onModel(LOCAL_MODEL)
      const done: FocusChange = { action: 'done', focusAreaId: area.id }
      const words = { text: `Marked “${area.name}” done`, undo: [{ action: 'keep' as const, focusAreaId: area.id }] }
      assert.equal(await store.getState().applyFocusChange(done, words, { words, place: 'focus:a' }), false)
      assert.deepEqual(store.getState().focus.failed, { attempt: { kind: 'change', change: done, record: words }, words, place: 'focus:a', reason: 'SQLITE_BUSY: database is locked' })
      assert.equal(store.getState().focus.history.length, 0)
      // Another screen cannot forget it; its own can.
      store.getState().forgetFailedFocusSave('focus:b')
      assert.equal(store.getState().focus.failed?.place, 'focus:a')
      store.getState().forgetFailedFocusSave('focus:a')
      assert.equal(store.getState().focus.failed, null)
      // A save that works leaves no failure; the history keeps its note.
      assert.equal(await store.getState().applyFocusChange(done, words, { words, place: 'focus:a' }), true)
      assert.equal(store.getState().focus.failed, null)
      assert.deepEqual(sent, ['done', 'done'])
      assert.equal(store.getState().focus.history.at(-1)?.text, words.text)
    } finally { stop() }
  })
})
