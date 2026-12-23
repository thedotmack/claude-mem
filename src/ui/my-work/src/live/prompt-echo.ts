// Whether display text repeats the owner's own words. My Work shows such text freely, but a shared page never
// carries it (R17.5): a request's first title can be its opening prompt's first sentence (request-judge.mjs
// ownTitle), and an ask or a goal can echo the quotes behind it.

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

// A title made from a prompt keeps a markdown link's words and drops its target (request-projection.mjs
// humanRequestTitle). A cut can leave the last target unclosed.
const withoutLinkTargets = (text: string) => text.replace(/\[([^\]]+)\]\((?:[^)]*\)|[^)\s]*$)/g, '$1')

/** The text as typed and with its link targets left out, since either side may have kept or dropped them. */
const comparedForms = (text: string) => [plain(text), plain(withoutLinkTargets(text))].filter(Boolean)

/** True when `text`, cut marks, case, punctuation and markdown aside, appears inside any of `words`. */
export function repeatsOwnerWords(text: string, words: readonly string[]): boolean {
  const wanted = comparedForms(text.replace(/…$/, ''))
  return words.some((said) => comparedForms(said).some((form) => wanted.some((part) => form.includes(part))))
}
