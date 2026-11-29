import { ArrowRightIcon, CheckIcon, MonitorIcon, MonitorSmartphoneIcon, RotateCwIcon } from 'lucide-react'
import { useRef, useState, type FormEvent, type ReactNode } from 'react'
import { interpolate, useI18n } from '@/lib/i18n'
import { DEFAULT_CLOUD_SYNC_OFFER, SETUP_CLOUD_SYNC_OFFERS, type SetupCloudSyncOffer } from '../../../../../shared/setup-funnel.ts'
import type { MemoryBranch } from '../setup-flow'
import { offerPriceWords } from '../format'
import { PageHeading, SetupActions, SetupButton, SetupRefusal, type SetupBack } from './shared'

/** The tools Cloud Sync's card names ("Also works with ChatGPT, Claude, Gemini and 5 more"), the first ones by name. */
const WORKS_WITH = ['ChatGPT', 'Claude', 'Gemini', 'OpenClaw', 'Hermes', 'Grok Bot', 'Muse', 'Dot'] as const
/**
 * The tools written out in the card's line; the rest are counted ("and 5 more"). Reason (E5, readable-font-size, whose
 * own example names three: "ChatGPT, Claude, Gemini and 5 more"). Measured 2026-11-29 in the side-by-side cards (design
 * pass Phase 12) at 1440: the line has 300px, three names take 363px and two take 307px, so it wraps to two rows either
 * way and naming fewer buys nothing; at 390 it takes two rows too.
 */
const WORKS_WITH_NAMED = 3

/** Display names for the two storage branches used by current and older installers. */
const BRANCH_NAMES: Record<MemoryBranch, string> = { home: 'This computer', go: 'Cloud Sync' }

// Every price line below is worded with offerPriceWords' values (format.ts), from the one price definition
// (CLOUD_SYNC_OFFER_TERMS): no amount or trial length is typed into the words.

/** The screen's headline when Cloud Sync is chosen: the takeaway is its price (design pass Phase 12, Claude D21). */
const OFFER_HEADLINES: Record<SetupCloudSyncOffer, string> = {
  cloud_sync_monthly: '{today} today. {price} a month after your {days}-day trial.',
  cloud_sync_annual: '{today} today, then {price} a year. No trial.',
}
/** The price on Cloud Sync's card. */
const OFFER_CARD_PRICES: Record<SetupCloudSyncOffer, string> = {
  cloud_sync_monthly: '{days} days free · {price}/month if you continue',
  cloud_sync_annual: '{today} today · {price}/year · No trial',
}
/** Each offer's line in the Cloud Sync plan choice. */
const OFFER_LABELS: Record<SetupCloudSyncOffer, string> = {
  cloud_sync_monthly: 'Monthly · {days} days free, then {price}/month if you continue',
  cloud_sync_annual: 'Annual · {today} today, then {price}/year. No trial.',
}
/** The button's words for each offer. */
const OFFER_ACTIONS: Record<SetupCloudSyncOffer, string> = {
  cloud_sync_monthly: 'Try Cloud Sync free for {days} days',
  cloud_sync_annual: 'Get annual Cloud Sync for {price}',
}

/**
 * Step 3: Cloud Sync or this computer, side by side on a desktop and two compact options stacked on a phone, so the
 * chosen one and the button are both on the first screen at 390 × 844 (design pass Phase 12, Codex D16). The headline
 * says what the chosen option costs. The cards are real radio buttons with plain looks (E13: rest, hover, keyboard
 * focus, selected). People already on Pro arrive with Cloud Sync selected and keep their plan. When the choice could not
 * be saved, `refusal` (the page's alert, setup-page.tsx) shows right above the button, the chosen option stays selected
 * and the button sends it again: "Retry saving choice", the one retry control (Codex D16). The button says so only while
 * the option chosen is the one that was refused; another option gets its own words, and the press sends that one.
 */
export function ChoiceScreen({ branch, cloudSyncOffer = DEFAULT_CLOUD_SYNC_OFFER, alreadyPro = false, saving = false, refusal, back, onChoose }: {
  branch: MemoryBranch; cloudSyncOffer?: SetupCloudSyncOffer; alreadyPro?: boolean; saving?: boolean; refusal?: ReactNode
  back?: SetupBack | null; onChoose: (branch: MemoryBranch, cloudSyncOffer: SetupCloudSyncOffer) => void
}) {
  const { t } = useI18n()
  const [selected, setSelected] = useState<MemoryBranch>(branch)
  const [offer, setOffer] = useState<SetupCloudSyncOffer>(cloudSyncOffer)
  // What the last press sent, so a refusal's "Retry saving choice" names only that option.
  const [sent, setSent] = useState<{ branch: MemoryBranch; offer: SetupCloudSyncOffer } | null>(null)
  const actionsRow = useRef<HTMLDivElement>(null)
  const submit = (event: FormEvent) => { event.preventDefault(); setSent({ branch: selected, offer }); onChoose(selected, offer) }
  const offerWords = offerPriceWords(offer)
  const newCloudSync = selected === 'go' && !alreadyPro
  // The plan choice is part of the option only for a new Cloud Sync customer (the only choice that sends an offer).
  const retrying = !!refusal && sent?.branch === selected && (!newCloudSync || sent.offer === offer)
  const headline = selected === 'home' ? t('Free. Your memory stays on this computer.')
    : alreadyPro ? t('Keep your existing plan') : interpolate(t(OFFER_HEADLINES[offer]), offerWords)
  const worksWith = interpolate(t('Also works with {names} and {count} more'), { names: WORKS_WITH.slice(0, WORKS_WITH_NAMED).join(', '), count: WORKS_WITH.length - WORKS_WITH_NAMED })
  return (
    <section aria-labelledby="choice-title">
      <PageHeading id="choice-title" title={headline} />
      <form onSubmit={submit}>
        <fieldset className="memory-cards" disabled={saving}>
          <legend className="sr-only">{t('Choose where to store and access your memory')}</legend>
          <label className="memory-card is-go">
            <span className="memory-card-head">
              <input className="memory-radio" type="radio" name="memory-option" value="go" aria-label={t(alreadyPro ? 'Cloud Sync, existing plan' : offer === 'cloud_sync_annual' ? 'Cloud Sync, annual' : 'Cloud Sync, monthly trial')} checked={selected === 'go'} onChange={() => setSelected('go')} />
              <MonitorSmartphoneIcon aria-hidden="true" />
              <span className="card-title">{t(BRANCH_NAMES.go)}</span>
            </span>
            <span className="card-price">{alreadyPro ? t('Keep your existing plan') : interpolate(t(OFFER_CARD_PRICES[offer]), offerWords)}</span>
            <span className="card-gets">
              <span><CheckIcon aria-hidden="true" />{t('Your memory on every device')}</span>
              <span><CheckIcon aria-hidden="true" />{worksWith}</span>
              <span><CheckIcon aria-hidden="true" />{t('Keep your existing memory provider')}</span>
            </span>
          </label>
          <label className="memory-card">
            <span className="memory-card-head">
              <input className="memory-radio" type="radio" name="memory-option" value="home" aria-label={t('This computer, free')} checked={selected === 'home'} onChange={() => setSelected('home')} />
              <MonitorIcon aria-hidden="true" />
              <span className="card-title">{t(BRANCH_NAMES.home)}</span>
            </span>
            <span className="card-price">{t('Free')}</span>
            <span className="card-gets">
              <span><CheckIcon aria-hidden="true" />{t('Memory stays on this computer')}</span>
              <span><CheckIcon aria-hidden="true" />{t('Your Claude account writes the memories')}</span>
              <span><CheckIcon aria-hidden="true" />{t('No claude-mem account needed')}</span>
            </span>
          </label>
        </fieldset>
        {newCloudSync && <fieldset className="cloud-sync-offers" disabled={saving}>
          <legend>{t('Choose your Cloud Sync plan')}</legend>
          <p className="cloud-sync-about">{t('Sync saved prompts, memories and summaries to your private account, along with Work View groups, progress, reviews and published links.')}</p>
          {SETUP_CLOUD_SYNC_OFFERS.map(value => <label key={value} className="cloud-sync-offer">
            <input type="radio" name="cloud-sync-offer" value={value} checked={offer === value} onChange={() => setOffer(value)} />
            <span>{interpolate(t(OFFER_LABELS[value]), offerPriceWords(value))}</span>
          </label>)}
          {offer === 'cloud_sync_monthly' && <p>{t('No card needed for your first trial.')}</p>}
        </fieldset>}
        {refusal && <SetupRefusal row={actionsRow}>{refusal}</SetupRefusal>}
        <SetupActions ref={actionsRow} back={saving ? null : back}>
          <SetupButton type="submit" busy={saving}>
            {retrying ? <><RotateCwIcon aria-hidden="true" />{t('Retry saving choice')}</>
              : <>{newCloudSync ? interpolate(t(OFFER_ACTIONS[offer]), offerWords) : t(selected === 'home' ? 'Use this computer' : 'Continue with my plan')} <ArrowRightIcon aria-hidden="true" /></>}
          </SetupButton>
        </SetupActions>
      </form>
    </section>
  )
}
