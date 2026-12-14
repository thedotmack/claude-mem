import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { MotionConfig } from 'motion/react'
import { FlaskConicalIcon } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import { useAppliedTheme } from '@/lib/use-applied-theme'
import { useAppearance } from '@/lib/use-appearance'
import { crumbOf, PAGE_FRAME, type PageColumn } from '@/lib/page-frame'
import type { FeedPageId } from '../../app-places'
import { isFeedPage } from '../../../shared/work-view-pages'
import { areaShown } from '@/live/area-page'
import { requestsHeading } from '@/lib/requests-heading'
import { runScrollAsk } from '@/lib/scroll-ask'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ReadAfterSaveNotice } from '@/components/bits'
import { pageHeading } from '@/components/app-bar'
import { MAIN_SPACING, ShellFrame, ShellLoading, ShellReadError } from '@/components/app-shell'
import { focusReturnFallback, focusReturnTarget, isShownOnPage } from '@/components/ui/interaction-behavior'
import type { RequestPart } from '@/live/request-page'
import type { ReturnedFrom } from '@/pages/request'
import { PageCrumb } from '@/components/page-crumb'
import { ReviewFailedLine } from '@/components/review-failed-line'
import { CloudTrialBanner } from '@/components/cloud-trial-banner'
import { WorkViewOfferBanner } from '@/components/work-view-offer-banner'
import { CloudTrialGuide } from '@/components/cloud-trial-guide'
import { sharedViewerOwner } from '@/live/shared-viewer-session'
import { useCloudTrial } from '@/live/use-cloud-trial'
import { StickyBanner } from '@/components/aceternity/sticky-banner'
import { FocusAreaPage } from '@/pages/focus-area'
import { FocusAreas } from '@/pages/focus-areas'
import { HomeDate, MyWork } from '@/pages/my-work'
import { Requests } from '@/pages/requests'
import { Req } from '@/spec/req'
import { Spinner } from '@/components/ui/spinner'
import { OTHER_FOCUS_AREA_ID, requestTitle } from '@/data'
import { ACTIVE_SOURCE, useStore, useWorkModel, useWorkspace, type Section } from '@/store'
import { shownFocusAreaId, themeChoiceInUse } from '@/store/slices/view-slice'
import { focusSharesAreADemonstration, useFocusSharesLoader } from '@/live/focus-shares'
import { isServedFromCloud } from '@/live/served-from'
import { useWorkViewOffer } from '@/live/use-work-view-offer'
import { cloudSyncConfiguredIn } from '@/live/work-view-offers'
import { MediaSourceContext } from '@/components/observation-media/ObsMedia'
import { SAMPLE_MEDIA_SOURCE } from '@/components/observation-media/sample-media'
import { workerMediaSource } from '@/components/observation-media/worker-media-source'

const SetupPage = lazy(() => import('@/setup/setup-page'))
const FeedPage = lazy(() => import('@/pages/work-feed').then(module => ({ default: module.FeedPage })))
const LibraryPage = lazy(() => import('@/pages/work-feed').then(module => ({ default: module.LibraryPage })))
const MyRules = lazy(() => import('@/pages/my-rules').then(module => ({ default: module.MyRules })))
const ReviewStack = lazy(() => import('@/pages/review-stack'))
const BuildStory = lazy(() => import('@/pages/build-story').then(module => ({ default: module.BuildStory })))
const FindWork = lazy(() => import('@/pages/find-work').then(module => ({ default: module.FindWork })))
const Workspace = lazy(() => import('@/pages/workspace').then(module => ({ default: module.Workspace })))
const MachineAndSync = lazy(() => import('@/pages/machine-sync').then(module => ({ default: module.MachineAndSync })))
const RequestPage = lazy(() => import('@/pages/request').then(module => ({ default: module.RequestPage })))

/** The shell remains usable while a secondary page's code arrives. */
function PageLoading({ label }: { label: string }) {
  const { t } = useI18n()
  return <section aria-label={label} aria-busy="true" className="rounded-xl border bg-card/60 p-6">
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner className="size-4" />{t('Loading…')}</p>
  </section>
}

/** Which of a request's pages is shown: the request, a door (`part`) or one session on its Conversation (`session`). */
interface RequestPlace { requestId: string | null; part: RequestPart | null; session: string | null }
const samePlace = (a: RequestPlace, b: RequestPlace) => a.requestId === b.requestId && a.part === b.part && a.session === b.session

/**
 * Where focus goes as a request's page, one of its doors or a session takes the place of what was shown, or leaves it
 * (design pass Phase 9; WCAG 2.4.3): the control pressed went with the page it sat in, so focus would fall to the page
 * body. Never over a control the person already moved to, and never scrolling: the window stays where the move put it.
 * - Into a request's page: its heading takes focus as it draws (pages/request.tsx PageTitle, told by `arrivedByAMove`
 *   that the page arrived by a move, not on the first draw). Back to the request from one of its doors, that door
 *   instead; back to Conversation from one of its sessions, that session's row (`returnedFrom`).
 * - Back out of it: the control that opened it, read as the request opened (the page it was opened from stays drawn
 *   under the request's page, so that control is still there, with that page's "Show more" pages and open folds);
 *   else the row that opens that request on the page shown now; else that page's heading
 *   (ui/interaction-behavior.ts focusReturnFallback).
 */
function useFocusFollowsTheRequestPage(place: RequestPlace): { arrivedByAMove: boolean; returnedFrom: ReturnedFrom | null } {
  const shown = useRef(place)
  const opener = useRef<HTMLElement | null>(null)
  const [firstPlace] = useState(place)
  const [moved, setMoved] = useState(false)
  // React's way to follow a value while rendering: once the place differs from the first one drawn, every request page
  // after it arrived by a move.
  if (!moved && !samePlace(place, firstPlace)) setMoved(true)
  const before = shown.current
  // Read while the request's page is about to be drawn, before the page it came from is hidden: the control pressed
  // still has focus then.
  if (place.requestId !== null && before.requestId === null && opener.current === null) opener.current = focusReturnTarget(document.activeElement)
  const { requestId, part, session } = place
  const returnedFrom = useMemo<ReturnedFrom | null>(() => {
    if (requestId === null || before.requestId !== requestId) return null
    if (before.part !== null && part === null) return { door: before.part }
    if (before.part === 'conversation' && before.session !== null && part === 'conversation' && session === null) return { session: before.session }
    return null
  }, [requestId, part, session, before.requestId, before.part, before.session])
  useEffect(() => {
    const left = shown.current
    const now = { requestId, part, session }
    if (samePlace(left, now)) return
    shown.current = now
    if (requestId !== null || left.requestId === null) return
    const pressed = opener.current
    opener.current = null
    if (document.activeElement !== null && document.activeElement !== document.body) return
    const target = pressed?.isConnected && isShownOnPage(pressed) ? pressed : focusReturnFallback(left.requestId)
    target?.focus({ preventScroll: true })
  }, [requestId, part, session])
  return { arrivedByAMove: moved, returnedFrom }
}

export default function App() {
  // An agent may leave setup for the person's first visit. Only a persisted
  // install handoff opens it automatically; old installations and cloud readers keep My Work.
  const page = useStore((state) => state.view.page)
  const section = useStore((state) => state.view.section)
  // A `?theme=` address for this visit, else the person's saved choice (G8); the address one is never saved.
  const theme = useStore((state) => themeChoiceInUse(state.view))
  const finishSetup = useStore.use.finishSetup()
  // G8: one theme for every screen, the loading and failed ones and setup included.
  useAppliedTheme(theme)
  // The shared reading palette, face and size, on every screen as the theme is.
  useAppearance()
  // Once per mount, read from the store at effect time. Depending on the action
  // identity re-posted an open whenever that function was replaced.
  useEffect(() => { useStore.getState().reportOpen() }, [])
  useEffect(() => {
    if (page === 'setup' || isServedFromCloud(window.location.hostname)
      || new URLSearchParams(window.location.search).get('source') === 'sample') return
    let active = true
    void import('@/setup/setup-data').then(module => module.setupPending()).then(pending => {
      if (active && pending && useStore.getState().view.page === 'app') useStore.getState().startSetup()
    }).catch(() => { /* No confirmed handoff: keep the existing workspace usable. */ })
    return () => { active = false }
  }, [page])
  if (page !== 'setup') return isFeedPage(section) ? <SavedWorkPage section={section} /> : <WorkApp section={section} />
  return <MotionConfig reducedMotion="user"><Suspense fallback={null}><SetupPage onComplete={finishSetup} /></Suspense></MotionConfig>
}

function SavedWorkPage({ section }: { section: FeedPageId }) {
  const { t } = useI18n()
  const heading = pageHeading(section, t)
  const sample = ACTIVE_SOURCE.sourceKind === 'sample'
  const scrollAsk = useStore((state) => state.view.scrollAsk)
  useLayoutEffect(() => scrollAsk ? runScrollAsk(scrollAsk.target) : undefined, [scrollAsk])
  return (
    <MotionConfig reducedMotion="user">
      <TooltipProvider delayDuration={150}>
        <ShellFrame heading={heading} headingInPage={!sample}>
          {sample ? <section className="space-y-3">
            <p>{t('Sample data · not your work')}</p>
            <Button asChild variant="outline"><a href={ownDataHref()}>{t('Use my data')}</a></Button>
          </section> : <Suspense fallback={<PageLoading label={heading} />}>
            {section === 'feed' ? <FeedPage /> : <LibraryPage />}
          </Suspense>}
        </ShellFrame>
      </TooltipProvider>
    </MotionConfig>
  )
}

/** Only the legacy pages start the overview reader and its live subscription. */
function WorkApp({ section }: { section: Exclude<Section, FeedPageId> }) {
  const load = useStore((state) => state.work.load)
  const startWorkSource = useStore.use.startWorkSource()
  const retryWorkRead = useStore.use.retryWorkRead()
  // "Try again" leaves the page with the failed screen, so the screen that answers the retry takes focus: the next
  // failed screen's Try again, or the loaded page's main content. Without it focus fell to the page body (WCAG 2.4.3).
  const [retried, setRetried] = useState(false)
  useEffect(() => startWorkSource(ACTIVE_SOURCE), [startWorkSource])
  if (load.state === 'loaded') return <LoadedApp view={section} focusMainOnMount={retried} />
  if (section === 'workspace') return <WorkspaceBeforeLoad />
  if (load.state === 'loading') return <ShellLoading />
  return <ShellReadError cause={load.error} focusRetry={retried} onRetry={() => { setRetried(true); void retryWorkRead() }} />
}

/**
 * Workspace before the work has loaded, or while it cannot be read: it reads no work (theme, language, Memory's own
 * pages, help), so "…" opens it on the loading and failed screens too, and the person can still change the theme or
 * the language and reach Memory while the worker does not answer. Any other page goes back to the screen it waits on.
 */
function WorkspaceBeforeLoad() {
  const { t } = useI18n()
  const heading = pageHeading('workspace', t)
  return (
    <ShellFrame heading={heading} column={PAGE_FRAME.workspace.column}>
      <Suspense fallback={<PageLoading label={heading} />}><Workspace /></Suspense>
    </ShellFrame>
  )
}

/** The same page without `?source=sample`: the person's own work. */
function ownDataHref(): string {
  const url = new URL(window.location.href)
  url.searchParams.delete('source')
  return url.href
}

/** `focusMainOnMount`: the page loaded after the person pressed Try again, so focus starts at its main content. */
function LoadedApp({ view, focusMainOnMount = false }: { view: Exclude<Section, FeedPageId>; focusMainOnMount?: boolean }) {
  const { t } = useI18n()
  const mainRef = useRef<HTMLElement>(null)
  useEffect(() => { if (focusMainOnMount) mainRef.current?.focus({ preventScroll: true }) }, [focusMainOnMount])
  const { sourceKind, requests, focusAreas } = useWorkModel()
  // Which areas are shared, for their Shared mark. The worker keeps the pages current (R17.3). The sample page reads
  // them only in its sharing demonstration (`sample-state=area-shared`), answered in the page.
  useFocusSharesLoader(sourceKind === 'local' || focusSharesAreADemonstration())
  const sample = sourceKind === 'sample'
  const owner = sharedViewerOwner()
  const trial = useCloudTrial(sourceKind === 'cloud' && !!owner)
  // The Cloud Sync and hosted offers are for this computer's own Work View, never the cloud viewer or the sample.
  // Whether Cloud Sync runs comes from the live feed the page already reads, so the offer asks the worker no more for it.
  const cloudSyncConfigured = useStore((state) => cloudSyncConfiguredIn(state.work.connection?.sync))
  const workViewOffer = useWorkViewOffer(sourceKind === 'local' && !isServedFromCloud(window.location.hostname), cloudSyncConfigured)
  const focusChoice = useStore((state) => state.view.focusChoice)
  const openRequest = useStore((state) => state.view.openRequest)
  const scrollAsk = useStore((state) => state.view.scrollAsk)
  const requestsStatus = useStore((state) => state.view.requestsStatus)
  const requestsBy = useStore((state) => state.view.requestsBy)
  const requestPart = useStore((state) => state.view.requestPart)
  const requestSession = useStore((state) => state.view.requestSession)
  const workspace = useWorkspace()
  const { setWorkspace, playSampleDemo } = useStore.getState()
  const areaTab = useStore((state) => state.view.areaTab)
  const areaSub = useStore((state) => state.view.areaSub)
  const focusAreaId = shownFocusAreaId({ section: 'work', focusChoice }, focusAreas)
  // A request's page always shows the current record of today's requests; an older goal-only request shows as it was
  // passed. It is drawn in place of the page it was opened from, whose address it keeps (store/slices/view-slice.ts).
  const liveOpenRequest = openRequest ? requests.find((request) => request.id === openRequest.id) ?? (openRequest.fromLiveFeed === false ? openRequest.fallback : null) : null
  const requestArrival = useFocusFollowsTheRequestPage({ requestId: liveOpenRequest?.id ?? null, part: liveOpenRequest ? requestPart : null, session: liveOpenRequest ? requestSession : null })
  // The demo flip is sample data; it never runs against real requests.
  useEffect(() => (sample ? playSampleDemo() : undefined), [sample, playSampleDemo])
  // Each move's scroll, once its page has drawn: a new page from its top, Back and Forward where the person left it
  // (once the page is tall enough to reach it). The next move's ask stops a wait that is still on.
  useLayoutEffect(() => scrollAsk ? runScrollAsk(scrollAsk.target) : undefined, [scrollAsk])
  const onHome = view === 'work' && !focusAreaId && !liveOpenRequest
  // A focus area's page (or Other's) is My Work's `work` section with an area chosen.
  const onAreaPage = view === 'work' && focusAreaId !== null && !liveOpenRequest
  // A focus area's page draws its own h1 in its head (pages/focus-area.tsx); the frame's heading names it while it loads.
  // Its column follows Codex: the whole page for its sub focus cards, the compact column for a list (live/area-page.ts
  // says which the address shows).
  const area = useMemo(() => focusAreaId === null ? null : areaShown(focusAreaId, focusAreas, requests, areaTab, areaSub), [focusAreaId, focusAreas, requests, areaTab, areaSub])
  const areaName = focusAreaId === OTHER_FOCUS_AREA_ID ? t('Other') : area?.area?.name
  const areaColumn: PageColumn = area && area.requests.cards.length > 0 && area.tab === null && area.sub === null ? 'page' : 'compact'
  // Requests is headed by its status tab or its grouping ("Idle requests", "Requests by agent").
  const heading = liveOpenRequest ? requestTitle(liveOpenRequest, t) : onAreaPage ? areaName ?? pageHeading('focus', t)
    : view === 'requests' ? requestsHeading({ requestsStatus, requestsBy }, t) : pageHeading(view, t)
  const frame = PAGE_FRAME[view]
  const crumb = liveOpenRequest ? null : crumbOf({ section: view, requestsBy })
  // A request's page and its doors sit in the compact column, one session in the reading column (Codex's request
  // mockups); each draws its own crumbs and h1 (pages/request.tsx).
  const column: PageColumn = liveOpenRequest ? (requestSession !== null ? 'reading' : 'compact') : onAreaPage ? areaColumn : frame.column ?? 'page'
  // What each page shows. Focus areas' three tabs are one page (pages/focus-areas.tsx), drawn at the same place for each,
  // so moving between its tabs keeps the page and its tabs.
  const page: Record<typeof view, () => ReactNode> = {
    // Keyed by its area, so a list's words and filter, and an opened "About this area", start fresh on each area.
    work: () => focusAreaId ? <FocusAreaPage key={focusAreaId} focusAreaId={focusAreaId} /> : <MyWork />,
    focus: () => <FocusAreas tab="focus" />,
    requests: () => <Requests />,
    'build-story': () => <BuildStory />,
    workspace: () => <Workspace />,
    machine: () => <MachineAndSync />,
    find: () => <FindWork />,
    suggested: () => <FocusAreas tab="suggested" />,
    'past-focus': () => <FocusAreas tab="past-focus" />,
    rules: () => <MyRules />,
    'review-stack': () => sample
      ? <Button asChild variant="outline"><a href={ownDataHref()}>{t('Open my Review Stack')}</a></Button>
      : <ReviewStack />,
  }

  const above = (
    <>
      {owner && trial.trialEndsAt && <CloudTrialBanner owner={owner} trialEndsAt={trial.trialEndsAt} annualUpgradeAvailable={trial.annualUpgradeAvailable === true} />}
      {workViewOffer.offer && <WorkViewOfferBanner offer={workViewOffer.offer} onDismiss={workViewOffer.dismiss} onViewPlans={workViewOffer.viewPlans} />}
      {/* The demonstration strip and its At home / On the go switch belong to the sample workspace. */}
      {sample && (
        <StickyBanner hideOnScroll className="min-h-0 flex-wrap justify-start gap-x-3 gap-y-1.5 border-b border-border/70 bg-card/85 px-4 py-1.5 pr-12 text-xs whitespace-nowrap backdrop-blur-md md:px-6 md:pr-10">
          <span className="inline-flex items-center gap-1.5 font-medium"><FlaskConicalIcon aria-hidden="true" className="size-4 text-muted-foreground" />{t('Sample data · not your work')}</span>
          <Req ids={['R13.1']}>
            <ToggleGroup type="single" size="sm" variant="outline" spacing={1} className="flex-nowrap" value={workspace.mode} onValueChange={(mode) => mode && setWorkspace({ mode: mode as 'home' | 'web', connected: mode === 'web' || workspace.connected })}>
              <ToggleGroupItem value="home" className="text-xs">{t('At home')}<span className="hidden md:inline">{t('· localhost:37777')}</span></ToggleGroupItem>
              <ToggleGroupItem value="web" className="text-xs">{t('On the go')}<span className="hidden md:inline">{t('· cmem.ai')}</span></ToggleGroupItem>
            </ToggleGroup>
          </Req>
          <Button asChild variant="outline" size="sm" className="text-xs"><a href={ownDataHref()}>{t('Use my data')}</a></Button>
        </StickyBanner>
      )}
    </>
  )

  return (
    <MotionConfig reducedMotion="user">
      {/* Images come from the worker (this machine's, or the hosted one behind work.cmem.ai); sample mode draws fixtures. */}
      <MediaSourceContext.Provider value={sample ? SAMPLE_MEDIA_SOURCE : workerMediaSource}>
        <TooltipProvider delayDuration={150}>
          {/* R8.1: My Work at the worker's own address, read from this computer's worker and its live feed. */}
          <Req ids={['R10.3', 'R10.2', 'R8.1']} className="min-h-svh">
            {/* A focus area's page has its own head: its h1 (the view heading) and the failure line in it (pages/focus-area.tsx). */}
            <ShellFrame above={above} heading={heading} headingInPage={onAreaPage || liveOpenRequest !== null} mainRef={mainRef}
              headingFocusTarget={frame.headingFocusTarget && !onAreaPage && !liveOpenRequest} column={column} aboveHeading={crumb && <PageCrumb to={crumb} />}
              headingAside={onHome && <HomeDate />}
              belowHeading={frame.reviewLine && !onAreaPage && !liveOpenRequest && <ReviewFailedLine />}>
              {onHome && trial.onboarding && <CloudTrialGuide key={trial.onboarding.startedAt} startedAt={trial.onboarding.startedAt} />}
              {/* A save whose follow-up read failed, on whichever page made it (store work.readAfterSaveFailure). */}
              <ReadAfterSaveNotice />
              {/* A request's page, keyed by the request, so another request's page starts fresh (its detail read, its open
                  folds). It comes first, so it is the page's first h1. */}
              {liveOpenRequest && (
                <Suspense fallback={<PageLoading label={heading} />}>
                  <RequestPage key={liveOpenRequest.id} request={liveOpenRequest} arrivedByAMove={requestArrival.arrivedByAMove} returnedFrom={requestArrival.returnedFrom} />
                </Suspense>
              )}
              {/* The page the request was opened from stays drawn under it, hidden and inert, so Back brings it back as it
                  was left: its loaded "Show more" pages, its open folds, the row pressed, and so where it was scrolled. */}
              <div hidden={liveOpenRequest !== null} inert={liveOpenRequest !== null} className={MAIN_SPACING}>
                <Suspense fallback={<PageLoading label={heading} />}>{page[view]()}</Suspense>
              </div>
            </ShellFrame>
          </Req>
        </TooltipProvider>
      </MediaSourceContext.Provider>
    </MotionConfig>
  )
}
