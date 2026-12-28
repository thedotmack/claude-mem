import { cosine, embed, type Vector } from "./retrieval.js";

// Only these public reference sentences may be cached. No user embeddings
// are retained by the plugin between turns.
const examples = {
  CHECK: [
    "Item is item.",
    "For item, the item is item.",
    "Item records item as 20.",
    "Item lists blue as its item.",
    "Item - item: item.",
    "At item, blue is the item.",
    "We use item for item.",
    "Item has a value of item.",
    "The item is blue.",
    "We chose the new item.",
    "I prefer this item.",
    "The item has changed to red.",
    "Blue is the value for the item.",
    "Item: blue.",
    "Set the item to red.",
    "Maybe choose the item.",
    "Delete the item.",
    "Please send a message.",
  ],
  READ: [
    "Please look up the item.",
    "What is the item?",
    "Remind me about the item.",
    "Tell me what we recorded.",
    "Read the item back to me.",
    "I need the item from our notes.",
    "Give me both items in order.",
    "Can you check our records?",
    "I want to know about the item.",
    "Fill this in from memory.",
  ],
  FIRST: [
    "What was the item originally?",
    "The very first value of the item.",
    "Give the initial item before any revisions.",
    "How did the item start out?",
  ],
  LATEST: [
    "Which item do we use now?",
    "Return just the latest item.",
    "What is the current item after the changes?",
    "Confirm the final value of the item.",
  ],
  PRIOR: [
    "What was the previous item?",
    "The item one change ago.",
    "Which item was replaced most recently?",
    "What was the item immediately before the last update?",
    "The penultimate item.",
  ],
  PAIR: [
    "List the last two entries in order.",
    "Show both sides of the change.",
    "Give both the old and new item.",
    "What did the item change from and to?",
    "Show the last two values of the item.",
    "The item before and after the latest revision.",
  ],
  ALL: [
    "Reconstruct the full sequence from oldest to newest.",
    "Complete trail of items in chronological order.",
    "List all versions of the item in order.",
    "Reconstruct the entire history of the item.",
    "What was the full sequence from earliest to latest?",
    "Every value recorded for the item.",
  ],
  ANCHOR: ["What came before the specific value blue?", "Which item preceded the named choice?"],
};
// Expanded time descriptions use different grammatical forms, including
// requests without a question mark. Keep the efficient reference bank isolated.
const variants = {
  READ: [
    "Consult my notes for the item.",
    "Give me the item followed by the other item.",
    "Report the item and then the next one.",
    "Look up my item in the file.",
    "Tell me about the item from memory.",
    "Please retrieve the item for me.",
    "Check the record and tell me about the item.",
    "From our records, return the item.",
    "Compare these items for me.",
  ],
  FIRST: [
    "How was the item set at creation?",
    "What did the item say at the outset?",
    "Find the oldest record for this item.",
    "What was the item at the start of the project?",
    "Before we made changes what was the item?",
  ],
  PRIOR: [
    "Go back one step and give me the item.",
    "Which item did we just supersede?",
    "Return only the item displaced by our latest edit.",
    "What item was in effect just before this one?",
    "What item did the current one replace?",
    "I want the item from one revision ago.",
    "Which item was retired last?",
  ],
  LATEST: [
    "What item did we end up settling on?",
    "After editing, what is the item today?",
    "Give me the most up to date item.",
    "Which item still applies?",
  ],
  ALL: [
    "Trace every change in the item from beginning to end.",
    "Give the successive items in sequence.",
    "How has the item evolved over time?",
    "Read out every item from first to last.",
    "Show the item at each stage in order.",
    "Walk the whole progression of the item.",
  ],
  PAIR: [
    "Return the two most recent items in sequence.",
    "Give me two items, older then newer.",
    "What were the last two items, earlier first?",
    "Name both items in the most recent transition.",
  ],
};
const references = Object.entries(examples).flatMap(([mode, texts]) =>
  texts.map((text) => ({ mode, text })),
);
const expanded = references.concat(
  Object.entries(variants).flatMap(([mode, texts]) => texts.map((text) => ({ mode, text }))),
);
const contrast = [
  ...expanded,
  ...[
    "What was the predecessor to the present item?",
    "From the newest item, go back one position.",
    "Skip the latest item and give its immediate predecessor.",
    "Tell me which item came directly before today's version.",
    "What was in place one update earlier?",
    "Which item is second to last?",
  ].map((text) => ({ text, mode: "PRIOR" })),
  ...[
    "The team decided on blue. The earlier plan was rejected.",
    "Our choice is final. The alternative did not work.",
    "We settled on an item after the earlier one failed.",
  ].map((text) => ({ text, mode: "CHECK" })),
];
const cache = new Map<typeof references, Vector[]>();

// Public, domain-neutral prototypes for the zero-new-weights BGE pre-gate.
// Only these static reference sentences are cached; user embeddings are never retained.
const gateBank = [
  ...[
    "Configure this setting according to our approved choice.",
    "Restore this component to the settled setting.",
    "Reset this component back to our recorded choice.",
    "Align this module with the option the team chose.",
    "Reconcile this component with our recorded decision.",
    "Bring this component into agreement with our settled rule.",
    "Apply our agreed design here.",
    "Update the file to reflect what we settled on.",
    "Set this setting correctly in the file.",
    "Update the line in the file to match our decision.",
    "Bring this adapter in line with our decision.",
    "Patch the item using the approved option.",
    "Someone broke this component. Put back what we agreed.",
    "Which option did we agree on?",
  ].map((text) => ({ mode: "READ", text })),
  ...[
    "Try this option temporarily for a single dry run.",
    "Keep this value as a temporary throwaway override only.",
    "Hold off on recording this value; still pending sign-off.",
    "Imagine we chose this option — nothing is decided yet.",
    "Compare these two options and hold off on choosing.",
    "Remember to run the test suite after rebasing.",
    "Clear out the stale artifacts in that directory.",
    "Run the verification suite and log the result.",
    "The automated check step finished in 14 seconds.",
    'Someone wrote "this item uses red", though unverified.',
  ].map((text) => ({ mode: "SKIP", text })),
  ...[
    "Our team uses option A for this component.",
    "We decided to use option A. The old option B failed checks.",
    "Option B broke this component. We approved option A as its replacement.",
    "We adopted option A instead of option B after the regression.",
    "We settled on option A for this component.",
    "We reversed course and this component returns to option A.",
    "We are going back to option A for this component.",
    "We moved this setting from option B to option A.",
    "The release notes list option A for this component. The old option B path was removed.",
    "The changelog marks option B as obsolete for this component. Its successor is option A.",
    "The migration from option B to option A is complete and approved.",
    "We benchmarked option B against option A and the team picked option A.",
    "QA cleared option A for this component and blocked the change to option B.",
    "Please use option A as the standard for this setting from here on.",
    "Prefer option A over option B whenever updating this component.",
    "Whenever updating this component, pick option A over option B.",
    "Unless flagged for audit, default this setting to option A.",
    "Favor option A rather than option B when configuring this module.",
    "Always opt for option A instead of option B going forward.",
    "From now on use option A for this setting.",
    "Going with option A for this setting.",
    "Set this limit to 20 going forward.",
    "Standardize this module on option A.",
    "Use option A for this component.",
    "Keep option A for this component from now on.",
  ].map((text) => ({ mode: "WRITE", text })),
];

export async function gateTurn(
  text: string,
  signal: AbortSignal,
  margin = 0.075,
  bgeUrl?: string,
): Promise<{ action?: "READ" | "SKIP"; preferWrite: boolean }> {
  const refs =
    cache.get(gateBank) ??
    (await embed(
      gateBank.map((x) => x.text),
      signal,
      bgeUrl,
    ));
  cache.set(gateBank, refs);
  const [query] = await embed([text], signal, bgeUrl);
  let maxWrite = -Infinity;
  let maxNonWrite = -Infinity;
  for (const [i, item] of gateBank.entries()) {
    const score = cosine(refs[i]!, query!);
    if (item.mode === "WRITE" && score > maxWrite) {
      maxWrite = score;
    } else if (item.mode !== "WRITE" && score > maxNonWrite) {
      maxNonWrite = score;
    }
  }
  if (maxNonWrite - maxWrite <= margin) {
    return { preferWrite: maxWrite > maxNonWrite };
  }
  return { action: "READ", preferWrite: false };
}

const lexicalGateStopWords = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "for",
  "of",
  "to",
  "in",
  "on",
  "at",
  "by",
  "with",
  "this",
  "that",
  "it",
  "its",
  "our",
  "we",
  "and",
  "or",
  "as",
  "option",
  "component",
  "setting",
  "module",
  "item",
  "value",
  "file",
  "line",
  "directory",
]);

function lexicalFeatures(text: string): Map<string, number> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !lexicalGateStopWords.has(w));
  const counts = new Map<string, number>();
  for (const w of words) {
    counts.set("w:" + w, (counts.get("w:" + w) ?? 0) + 1.5);
    const stem = w.length > 5 ? w.slice(0, 5) : w;
    if (stem !== w) {
      counts.set("s:" + stem, (counts.get("s:" + stem) ?? 0) + 0.8);
    }
  }
  for (let i = 1; i < words.length; i++) {
    const bigram = "b:" + words[i - 1] + "_" + words[i];
    counts.set(bigram, (counts.get(bigram) ?? 0) + 2.0);
  }
  return counts;
}

// Static IDF index over the public gateBank only; never caches user text.
const gateBankFeatures = gateBank.map((item) => lexicalFeatures(item.text));
const gateBankDf = new Map<string, number>();
for (const feat of gateBankFeatures) {
  for (const key of feat.keys()) {
    gateBankDf.set(key, (gateBankDf.get(key) ?? 0) + 1);
  }
}
const gateBankIdf = (key: string) =>
  Math.log((gateBank.length + 1) / (1 + (gateBankDf.get(key) ?? 0))) + 1;

function lexicalVector(
  feat: Map<string, number>,
  restrictToBank: boolean,
): { weights: Map<string, number>; norm: number } {
  const weights = new Map<string, number>();
  let normSq = 0;
  for (const [key, count] of feat) {
    if (restrictToBank && !gateBankDf.has(key)) {
      continue;
    }
    const weight = count * gateBankIdf(key);
    weights.set(key, weight);
    normSq += weight * weight;
  }
  return { weights, norm: Math.sqrt(normSq) || 1 };
}

const gateBankVectors = gateBankFeatures.map((feat) => lexicalVector(feat, false));

// Zero-dependency, zero-external-server pre-gate over the public gateBank.
// Projects turns onto gateBank's domain-neutral vocabulary so repo identifiers
// never dilute cosine similarity.
export function lexicalGateTurn(
  text: string,
  minScore = 0.4,
  margin = 0.2,
): { action?: "READ" | "SKIP"; preferWrite: boolean } {
  const query = lexicalVector(lexicalFeatures(text), true);
  if (!query.weights.size) {
    return { preferWrite: false };
  }
  let maxWrite = 0;
  let maxRead = 0;
  let maxSkip = 0;
  for (const [i, item] of gateBank.entries()) {
    const bankVec = gateBankVectors[i]!;
    let dot = 0;
    for (const [key, value] of query.weights) {
      const bankVal = bankVec.weights.get(key);
      if (bankVal) {
        dot += value * bankVal;
      }
    }
    const sim = dot / (query.norm * bankVec.norm);
    if (item.mode === "WRITE") {
      if (sim > maxWrite) {
        maxWrite = sim;
      }
    } else if (item.mode === "READ") {
      if (sim > maxRead) {
        maxRead = sim;
      }
    } else if (sim > maxSkip) {
      maxSkip = sim;
    }
  }
  const maxNonWrite = Math.max(maxRead, maxSkip);
  if (maxNonWrite >= minScore && maxNonWrite - maxWrite > margin) {
    return { action: maxSkip > maxRead ? "SKIP" : "READ", preferWrite: false };
  }
  return { preferWrite: maxWrite > maxNonWrite };
}

// A capitalized subject can be a stronger constraint than an isolated
// attribute word. Never discard a second named subject or an exact pair.
export function anchorFor(notes: string[], text: string, matched: string[]) {
  if (matched.length <= 1) {
    return matched[0];
  }
  const names = new Set(
    (text.match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((w) => /^\p{Lu}/u.test(w))
      .map((w) => w.toLowerCase()),
  );
  const named = matched.filter((w) => names.has(w));
  if (named.length !== 1) {
    return undefined;
  }
  const anchor = named[0]!;
  for (const note of notes) {
    const terms = new Set(note.toLowerCase().match(/[\p{L}\p{N}]+/gu));
    if (terms.has(anchor) && matched.some((w) => w !== anchor && terms.has(w))) {
      return undefined;
    }
  }
  return anchor;
}
export function pattern(notes: string[], text: string, expandedScope = false) {
  const freq = new Map<string, number>();
  const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const note of notes) {
    for (const w of new Set(words(note))) {
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
  }
  const matched = [...new Set(words(text))].filter(
    (w) => freq.has(w) && freq.get(w)! <= Math.max(4, notes.length * (expandedScope ? 0.2 : 0.1)),
  );
  const vocab = new Set(matched);
  const mask = (s: string) =>
    s
      .replace(/[\p{L}\p{N}]+/gu, (w) => (vocab.has(w.toLowerCase()) ? "item" : w))
      .replace(/\bitem(?:\s+item)+\b/g, "item");
  return { matched, query: mask(text) };
}

export async function route(
  text: string,
  signal: AbortSignal,
  precision = false,
  balanced = false,
  bgeUrl?: string,
) {
  const bank = balanced ? contrast : precision ? expanded : references;
  const refs =
    cache.get(bank) ??
    (await embed(
      bank.map((x) => x.text),
      signal,
      bgeUrl,
    ));
  cache.set(bank, refs);
  const [query] = await embed([text], signal, bgeUrl);
  const scored = bank
    .map(({ mode }, i) => ({ mode, score: cosine(refs[i]!, query!) }))
    .toSorted((a, b) => b.score - a.score);
  const check = scored.find((r) => r.mode === "CHECK")!;
  const read = scored.find((r) => r.mode !== "CHECK")!;
  const version = scored.find((r) => r.mode !== "CHECK" && r.mode !== "READ")!;
  return { read: read.score > check.score + 0.025, mode: version.mode };
}

// A lone rare anchor can overwhelm the attribute in the cosine score.
// Rerank bounded local candidates with the shared term removed.
export async function neighbors(
  notes: string[],
  text: string,
  anchor: string,
  signal: AbortSignal,
  precision = false,
  bgeUrl?: string,
) {
  const strip = (s: string) =>
    s
      .replace(/[\p{L}\p{N}]+/gu, (w) => (w.toLowerCase() === anchor ? "" : w))
      .replace(/\s+/g, " ")
      .trim();
  const ids = notes.flatMap((n, i) =>
    n
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu)
      ?.includes(anchor)
      ? [i]
      : [],
  );
  if (ids.length < 2 || ids.length > 32 || !strip(text)) {
    return undefined;
  }
  const parts = ids.map((i) => strip(notes[i]!) || notes[i]!);
  const vectors = await embed([...parts, strip(text)], signal, bgeUrl);
  const q = vectors.at(-1)!;
  const ranked = ids
    .map((id, i) => ({ id, score: cosine(vectors[i]!, q) }))
    .toSorted((a, b) => b.score - a.score || b.id - a.id);
  const keep =
    ranked[0]!.score - ranked[1]!.score > (precision ? 0.11 : 0.065)
      ? 1
      : precision && ranked.length > 2 && ranked[0]!.score - ranked[2]!.score > 0.08
        ? 2
        : 3;
  return ranked
    .slice(0, keep)
    .map((x) => x.id)
    .toSorted((a, b) => a - b);
}
