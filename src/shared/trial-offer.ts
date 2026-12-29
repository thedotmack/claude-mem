/**
 * Whether a free Cloud Sync trial can start with no credit card, so the installer and its setup page may say so. A card is
 * required unless cmem.ai's admin switch says otherwise.
 *
 * Asked only during an install or on the setup page, and the request carries nothing about them. Anything
 * but a clear "yes" leaves the wording out: offline, slow, or an answer this version doesn't know.
 */
const TRIAL_OFFER_URL = 'https://cmem.ai/api/public/trial-offer'
const TIMEOUT_MS = 2_000

export async function fetchNoCardWording(request: typeof fetch = fetch): Promise<boolean> {
  try {
    const response = await request(TRIAL_OFFER_URL, {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const offer = response.ok ? await response.json() as { version?: unknown; noCardWording?: unknown } | null : null
    return offer?.version === 1 && offer.noCardWording === true
  } catch {
    // [ANTI-PATTERN IGNORED]: being offline is normal here, and saying nothing about the card is always true.
    return false
  }
}
