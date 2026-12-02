import type { Request, WorkProductKind } from '../data.ts'

type Product = Request['workProduct'][number]

// Relative import with the .ts extension, like src/live: the mapper test loads this under node --test, which has no path alias.
/**
 * A request's deliverables (R5.12): the things a person opens — bucket
 * copies claude-mem kept, published pages, decks and documents, pull
 * requests. Commits and branches are history, so they sit under the
 * request's Records (design pass Phase 9, live/request-page.ts).
 */
export function isCardDeliverable(product: Product): boolean {
  return product.deliverable === true || !['Commit', 'Branch'].includes(product.kind)
}

/**
 * The parts of a GitHub address that name a pull request, a commit or a release: owner, repository, then the number,
 * the sha or the tag (still percent-encoded, as the address spells it).
 */
const GITHUB_PULL_REQUEST = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/
const GITHUB_COMMIT = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/commit\/([0-9a-f]{7,40})/
const GITHUB_RELEASE = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/releases\/tag\/([^/?#]+)/
/** The digits a commit is known by in git's own short form. */
const SHORT_SHA_LENGTH = 7

/**
 * Words a recorded command left where the shell was to fill in a value: a `$name`, `${...}`, `$(...)` or a positional
 * `$1` at their start. A record keeps the command as it was typed, so `gh pr create --title "$t (rehost #6241)"` kept
 * "$t (rehost #6241)", not the title GitHub shows. Only the start is read: a title that names a variable inside its words
 * ("fix: recognize ${HOME} spellings", "Update README with $CMEM links") was typed that way, often in single quotes,
 * which the shell never fills in. The worker keeps every product as recorded (a product is part of a request's review
 * fingerprint, work-product.test.mjs), so these words are read where they are shown.
 */
const STARTS_UNEXPANDED = /^\$(?:[A-Za-z_{(]|\d)/
/**
 * A branch name that is one shell variable and nothing else (`$head`, `${branch}`, `$1`), or the bare "$" a push to
 * `HEAD:$(git branch --show-current)` leaves: it never says which branch was pushed. A name with literal words around a
 * variable (`fix/$n`) still says part of it and stays.
 */
const ONLY_UNEXPANDED = /^\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[^}]*\}|\d+)?$/

/** Whether Records' Repository lists a branch or commit: never a branch whose recorded name says nothing (ONLY_UNEXPANDED). */
export const isRepositoryListed = (product: Pick<Product, 'kind' | 'label'>): boolean => product.kind !== 'Branch' || !ONLY_UNEXPANDED.test(product.label)

/**
 * A release's tag as people read it. A tag whose percent-escapes do not decode (decodeURIComponent throws) is shown as
 * the address spells it, which is still the address's own words.
 */
function releaseTag(encoded: string): string {
  try { return decodeURIComponent(encoded) } catch { return encoded }
}

/**
 * The name a deliverable shows (c-request-card-deliverables M, c-bits-product-link F: "PR · claude-mem #6229", where
 * the recorded title was only "github.com"). Real names only where the data has them: nothing is made up.
 *
 * - A GitHub pull request reads "#6229 · <title>". When its recorded title says nothing (it only repeats the host,
 *   only repeats the number as "PR #6229" or "#6229", or starts with words the shell was to fill in, such as "$t",
 *   STARTS_UNEXPANDED), it reads "claude-mem #6229".
 * - Any other recorded title stays, unless it only repeats its address's host. Then the address names it where it can:
 *   a GitHub commit reads "claude-mem @0123456", a GitHub release "claude-mem v12.1.0" (its tag, decoded). Any other
 *   address (an issue, another site, "www.github.com") keeps the host.
 */
export function deliverableName(product: Pick<Product, 'label' | 'href'>): string {
  const href = product.href ?? ''
  const host = /^https?:\/\/([^/?#]+)/.exec(href)?.[1]
  const onlyHost = host !== undefined && (product.label === host || product.label === host.replace(/^www\./, ''))
  const pullRequest = GITHUB_PULL_REQUEST.exec(href)
  if (pullRequest) {
    const [, repo, number] = pullRequest
    const saysNothing = onlyHost || product.label === `#${number}` || product.label === `PR #${number}` || STARTS_UNEXPANDED.test(product.label)
    return saysNothing ? `${repo} #${number}` : `#${number} · ${product.label}`
  }
  if (!onlyHost) return product.label
  const commit = GITHUB_COMMIT.exec(href)
  if (commit) return `${commit[1]} @${commit[2].slice(0, SHORT_SHA_LENGTH)}`
  const release = GITHUB_RELEASE.exec(href)
  if (release) return `${release[1]} ${releaseTag(release[2])}`
  return product.label
}

/**
 * The Deliverables page's filters (c-bits-product-link M: All, Docs and pages, Code), one per kind. A plain link is
 * something to open and read, so it sits with docs and pages (the review leaves that open).
 */
export type DeliverableGroup = 'docs-and-pages' | 'code'
export const DELIVERABLE_GROUP: Record<WorkProductKind, DeliverableGroup> = {
  PR: 'code', Commit: 'code', Branch: 'code', Page: 'docs-and-pages', Deck: 'docs-and-pages', Doc: 'docs-and-pages', File: 'docs-and-pages', Link: 'docs-and-pages',
}

/**
 * Things a person opens come first (c-bits-product-link M; commits and the branch filled the first screen): first
 * what has somewhere to open, in this order of kinds, then what has not; commits last, where the list folds them into
 * one row. Equal items keep their recorded order.
 */
const OPENING_ORDER: Record<WorkProductKind, number> = { PR: 0, Page: 1, Deck: 2, Doc: 3, File: 4, Link: 5, Branch: 6, Commit: 7 }

export function deliverablesInOpeningOrder<T extends Pick<Product, 'kind' | 'href'>>(products: readonly T[]): T[] {
  const rank = (product: T) => [product.kind === 'Commit' ? 1 : 0, product.href ? 0 : 1, OPENING_ORDER[product.kind]]
  return products
    .map((product, index) => ({ product, index, rank: rank(product) }))
    .sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2] || a.index - b.index)
    .map(({ product }) => product)
}
