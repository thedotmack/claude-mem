import { expect, it, vi } from "vitest";
import {
  phraseMatch,
  subjectHistory,
  shortlist,
  pinpoint,
  embeddingPool,
  rank,
  embed,
  coverage,
  versionWindow,
  resolveLoopbackUrl,
} from "./retrieval.js";
const facts = [
  "Our Atlas database is PostgreSQL.",
  "Our Birch logo is green.",
  "Our Atlas database is SQLite.",
  "Our Atlas database is PostgreSQL.",
  ...Array.from({ length: 8 }, (_, i) => "Other record " + i),
];
const query = "What is the Atlas database?";
it("keeps chronological versions including rollbacks", () => {
  expect(rank(facts, query, [], "timeline").ids).toEqual([0, 2, 3]);
});
it("bounds hybrid and compact contexts", () => {
  expect(rank(facts, query, [], "compact").ids).toEqual([2, 3]);
  expect(rank(facts, query, [], "hybrid").ids).toEqual([0, 2, 3]);
});
it("uses semantic neighbors without a literal overlap", () => {
  const r = rank(
    ["blue", "green", "red"],
    "sea",
    [
      [1, 0],
      [0, 1],
      [-1, 0],
      [1, 0],
    ],
    "compact",
  );
  expect(r.ids).toEqual([0, 1]);
});
it("delegates ambiguous queries and long histories", () => {
  expect(rank(facts, "Birch logo", [], "adaptive").resolve).toBe(false);
  expect(rank(facts, "What about the rest?", [], "adaptive").resolve).toBe(true);
  expect(rank([...facts, facts[2]!], query, [], "adaptive").resolve).toBe(true);
});
it("rejects malformed vectors and disables redirects", async () => {
  const mock = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ data: [{ index: 0, embedding: [] }] }) });
  vi.stubGlobal("fetch", mock);
  try {
    await expect(embed(["sample"], new AbortController().signal)).rejects.toThrow("Invalid vector");
    expect(mock).toHaveBeenCalledWith(
      "http://127.0.0.1:18467/v1/embeddings",
      expect.objectContaining({ redirect: "error" }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
it("keeps all rollback positions for a short ambiguous timeline", () => {
  expect(rank([facts[0]!, facts[2]!, facts[3]!], query, [], "adaptive")).toEqual({
    ids: [0, 1, 2],
    resolve: true,
  });
});

it("allocates evidence across independent attributes and retains latest values", () => {
  const history = [
    "Our Atlas paint is blue.",
    "Our Atlas paint is green.",
    "Our Atlas finish is matte.",
    "Our Atlas paint is red.",
    ...Array.from({ length: 18 }, (_, i) => "Fixture record " + i),
  ];
  expect(coverage(history, "Atlas paint and finish?", []).ids).toEqual([2, 3]);
  expect(coverage(history, "Atlas paint?", [])).toEqual({ ids: [0, 1, 3], temporal: true });
});
it("selects a model-requested version window by position, including equal values", () => {
  const times = [1, 2, 3, 4];
  expect(versionWindow(times, "LATEST")).toEqual([4]);
  expect(versionWindow(times, "PRIOR")).toEqual([3, 4]);
  expect(versionWindow(times, "FIRST")).toEqual([1]);
  expect(versionWindow(times, "PAIR")).toEqual([3, 4]);
  expect(versionWindow(times, "malformed")).toEqual([2, 3, 4]);
});
it("retains the same setting across separate entities", () => {
  const notes = [
    "Our Birch finish is silk.",
    "Our Atlas finish is matte.",
    "Our Atlas finish is gloss.",
    ...Array.from({ length: 15 }, (_, i) => "Fixture record " + i),
  ];
  expect(coverage(notes, "Birch and Atlas finish?", []).ids).toEqual([0, 2]);
});

const mixed = [
  "Mica uses blue for panel paint.",
  "The panel paint on Quill is ochre.",
  "The panel paint on Mica is silver.",
  "Mica frame size is large.",
  "Blue is the panel paint for Mica.",
  "Quill frame size is small.",
  "Quill panel paint is white.",
  ...Array.from({ length: 24 }, (_, i) => "Other entry " + i),
];
it("links reordered versions while keeping another subject out", () => {
  expect(coverage(mixed, "Mica panel paint?", [], true)).toEqual({
    ids: [0, 2, 4],
    temporal: true,
  });
});
it("does not merge competing fields with a shared subject", () => {
  expect(coverage(mixed, "Mica panel paint and frame size?", [], true).ids).toEqual([3, 4]);
});
it("skips vector work for unique intersections and limits semantic search to matching records", () => {
  expect(embeddingPool(mixed, "Mica frame size?")).toEqual([]);
  expect(embeddingPool(mixed, "Mica colour?")).toEqual([0, 2, 3, 4]);
  expect(embeddingPool(mixed, "unknown?")).toHaveLength(mixed.length);
});

it("does not let common connective terms select a neighboring subject instead of earlier records", () => {
  const events = [
    "The finish of North is red.",
    "North set its finish to green.",
    "Blue is the finish at North.",
    "The finish for East is white.",
    "The finish at West is black.",
    "North approved an invoice.",
    "East reviewed stock.",
    ...Array.from({ length: 73 }, (_, i) =>
      i % 3 === 0 ? "The file for unit " + i : "Inventory record " + i,
    ),
  ];
  expect(coverage(events, "What is the history of the finish for North?", [], true)).toEqual({
    ids: [0, 1, 2],
    temporal: true,
  });
});
it("prefers a compound subject over an incidental qualifier without merging two projects", () => {
  const notes = [
    "Aster tools uses Rust",
    "Our Pine tools uses Go",
    "Aster reports uses C",
    ...Array.from({ length: 18 }, (_, i) => "record " + i),
  ];
  expect(coverage(notes, "Our Aster tools?", [], true, true, true).ids).toEqual([0]);
  expect(coverage(notes, "Aster tools and Pine tools?", [], true, true, true).ids).toEqual([0, 1]);
});
it("shortcuts only unique evidence and defers repeated or competing records", () => {
  expect(
    pinpoint([...facts, "Extra information", "More data", "Additional item"], "Which Birch logo?"),
  ).toEqual([1]);
  expect(
    pinpoint([...facts, "Extra information", "More data", "Additional item"], query),
  ).toBeUndefined();
  expect(
    pinpoint(
      [...facts, "Extra information", "More data", "Additional item"],
      "Birch logo and Atlas database?",
    ),
  ).toBeUndefined();
  expect(
    pinpoint([...facts, "Extra information", "More data", "Additional item"], "Birch?"),
  ).toBeUndefined();
});

it("uses a compound containing a frequent noun without resolving competing versions", () => {
  const rows = Array.from({ length: 20 }, (_, i) =>
    i < 8 ? "Orchard build " + i : "Library " + i,
  );
  rows[0] = "Copper build is blue";
  expect(phraseMatch(rows, "Copper build?")).toEqual([0]);
  rows[1] = "Copper build is green";
  expect(phraseMatch(rows, "Copper build?")).toBeUndefined();
  expect(shortlist(rows, "build library")).toHaveLength(6);
});

it("preserves an ordered compound timeline and refuses conflicting subjects", () => {
  const rows = [
    "Copper mesh used oak",
    "Slate frame used pine",
    "Copper mesh uses birch",
    ...Array.from({ length: 14 }, (_, i) => "Extra detail " + i),
  ];
  expect(subjectHistory(rows, "Current copper mesh?")).toEqual([0, 2]);
  expect(subjectHistory(rows, "Current slate frame?")).toEqual([1]);
  expect(subjectHistory(rows, "current mesh?")).toBeUndefined();
  expect(
    subjectHistory([...rows, "Slate frame uses ash"], "Copper mesh and slate frame?"),
  ).toBeUndefined();
});

it("strict subjectHistory ignores high-frequency prepositions and cross-sentence overlaps", () => {
  const rows = [
    "We settled on red for Harbor relay paint.",
    "The Harbor relay paint decision changed to green.",
    "Harbor relay paint returns to blue.",
    "Cinder works went live with silk for accent tones. That ended our trial.",
    "Harbor relay went live with matte for accent tones.",
    ...Array.from({ length: 15 }, (_, i) => "Standard record for unit " + i + " uses the value."),
  ];
  expect(subjectHistory(rows, "Which value for Harbor relay paint?", true)).toEqual([0, 1, 2]);
  expect(
    subjectHistory(rows, "Bring back the accent tones that shipped on Harbor relay.", true),
  ).toEqual([4]);
});

it("resolveLoopbackUrl allows only loopback HTTP URLs and rejects remote or non-HTTP URLs", () => {
  expect(
    resolveLoopbackUrl("http://127.0.0.1:37777", "http://127.0.0.1:37701/api/memory/save", "/api/memory/save"),
  ).toBe("http://127.0.0.1:37777/api/memory/save");
  expect(
    resolveLoopbackUrl("http://localhost:11434/v1/embeddings", "http://127.0.0.1:18467/v1/embeddings"),
  ).toBe("http://localhost:11434/v1/embeddings");
  expect(
    resolveLoopbackUrl("http://[::1]:37777", "http://127.0.0.1:37701/api/memory/save", "/api/memory/save"),
  ).toBe("http://[::1]:37777/api/memory/save");
  expect(resolveLoopbackUrl("https://127.0.0.1:37777", "http://127.0.0.1:37701/api/memory/save")).toBeUndefined();
  expect(resolveLoopbackUrl("http://192.168.1.5:37777", "http://127.0.0.1:37701/api/memory/save")).toBeUndefined();
  expect(resolveLoopbackUrl("https://example.com/api/memory/save", "http://127.0.0.1:37701/api/memory/save")).toBeUndefined();
  expect(resolveLoopbackUrl("not-a-url", "http://127.0.0.1:37701/api/memory/save")).toBeUndefined();
});
