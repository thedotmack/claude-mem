/**
 * Whether to say that the free Cloud Sync trial needs no credit card. cmem.ai's admin switches that wording on and off
 * for its own pages and emails, and the installer and its setup page follow it.
 *
 * Asked only while a person is installing or on the setup page, and the request carries nothing about them. Anything
 * but a clear "no" keeps the wording: offline, slow, or an answer this version doesn't know.
 */
const TRIAL_OFFER_URL = 'https://cmem.ai/api/public/trial-offer'
const TIMEOUT_MS = 2_000

export async function fetchNoCardWording(request: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await request(TRIAL_OFFER_URL, {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const offer = response.ok ? await response.json() as { version?: unknown; noCardWording?: unknown } | null : null
    return !(offer?.version === 1 && offer.noCardWording === false)
  } catch {
    // [ANTI-PATTERN IGNORED]: being offline is normal here, and the wording that ships is always true.
    return true
  }
}
