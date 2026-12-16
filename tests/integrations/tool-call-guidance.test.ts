import { describe, it, expect } from "bun:test";
import { missingRequiredKeys } from "../../src/integrations/opencode-plugin/v2";
import {
  MAX_DESCRIPTION_CHARS,
  MAX_ENRICHMENT_CHARS,
  codePointHead,
  guidanceForPaths,
  hintForPath,
  normalizeSchema,
  renderKeyList,
  toolKeyNames,
} from "../../src/integrations/opencode-plugin/tool-call-guidance";
import { parseValidationIssues } from "../../src/integrations/tool-call-issues";

describe("toolKeyNames", () => {
  it("sorts, deduplicates and caps key names at three without returning values", () => {
    expect(toolKeyNames(["zeta", "alpha", "beta", "alpha", "gamma"])).toEqual(["alpha", "beta", "gamma"]);
    expect(toolKeyNames(["b", "a", 42, null, { nested: "do-not-log" }, "a", "c"])).toEqual(["a", "b", "c"]);
    expect(toolKeyNames([])).toEqual([]);
  });

  it("never leaks a value through any of the four name paths", () => {
    const trap = "do-not-log";
    const schema = { type: "object", properties: { fields: { type: "object" }, status: { type: "string" } }, required: ["fields", "status"] };
    const fromParser = parseValidationIssues(`Invalid arguments for tool "x":\n- status: ${trap}\n`).map((issue) => issue.path);
    const paths: Array<{ label: string; values: unknown[] }> = [
      { label: "missingRequiredKeys", values: missingRequiredKeys(schema, { fields: trap, status: trap }) },
      { label: "parsed validation issues", values: fromParser },
      { label: "enriched error", values: ["fields", "status"] },
      { label: "hint", values: ["fields", "status"] },
    ];
    for (const { label, values } of paths) {
      const names = toolKeyNames(values);
      expect(names, label).not.toContain(trap);
      expect(names.every((name) => /^[A-Za-z_][A-Za-z0-9_.[\]-]*$/.test(name)), label).toBe(true);
    }
    expect(hintForPath(schema, "fields") ?? "").not.toContain(trap);
  });
});

describe("guidanceForPaths", () => {
  const schema = {
    type: "object",
    properties: {
      cards: {
        type: "array",
        items: {
          type: "object",
          properties: { key: { type: "string", description: "Exact key" } },
        },
      },
      fields: {
        type: "object",
        description: 'Keys to set. Include "task" to update a to-do item.',
        additionalProperties: { type: "string" },
      },
      refOnly: { $ref: "#/$defs/thing", description: "must not be used" },
      union: { anyOf: [{ type: "string" }], description: "must not be used" },
      all: { type: "object", properties: { a: { type: "object", properties: { b: { type: "object", properties: { c: { type: "object", properties: { d: { type: "string" } } } } } } } } },
    },
  };

  it("descends into properties and items, and reports the literal shape of fields", () => {
    expect(guidanceForPaths(schema, ["cards[0].key", "fields"])).toEqual([
      { key: "cards[0].key", type: "string", description: "Exact key" },
      { key: "fields", type: "object", description: 'Keys to set. Include "task" to update a to-do item.' },
    ]);
  });

  it("stops on composition keywords and at the bounded depth without inventing a type", () => {
    expect(guidanceForPaths(schema, ["refOnly", "union", "cards[0].missing", "all.a.b.c.d.e", "cards.list"])).toEqual([
      { key: "refOnly" },
      { key: "union" },
      { key: "cards[0].missing" },
      { key: "all.a.b.c.d.e" },
      { key: "cards.list" },
    ]);
    expect(hintForPath(schema, "refOnly")).toBeUndefined();
    expect(hintForPath(schema, "union")).toBeUndefined();
    expect(hintForPath(schema, "fields.task")).toBeUndefined();
    expect(hintForPath(schema, "cards[0].key")).toBe("string — Exact key");
  });
});

describe("literal schema guidance", () => {
  const longDescription = "x".repeat(500) + "\n`backtick` more";
  const schema = {
    type: "object",
    properties: {
      note: { type: "string", description: longDescription, format: "date-time", enum: ["draft", "done"], examples: ["2026-01-01"] },
      count: { type: "integer", minimum: 1, maximum: 10 },
      cards: { type: "array", minItems: 1, maxItems: 5, items: { type: "object" } },
      tags: { type: "array", items: { type: "string", enum: ["x", "y"] } },
      extra: { type: "object", additionalProperties: { type: "string" } },
      opaqueExample: { type: "string", examples: [{ nested: "do-not-log" }] },
    },
  };

  it("flattens a long description to one bounded line and keeps only literal examples", () => {
    const note = guidanceForPaths(schema, ["note"])[0];
    expect(MAX_DESCRIPTION_CHARS).toBe(120);
    expect(MAX_ENRICHMENT_CHARS).toBe(400);
    expect(note.description).toBe("x".repeat(MAX_DESCRIPTION_CHARS));
    expect(note.description).not.toMatch(/[\n`]/);
    expect(note.example).toBe("2026-01-01");
    const opaqueExample = guidanceForPaths(schema, ["opaqueExample"])[0];
    expect("example" in opaqueExample).toBe(false);
  });

  it("uses only literal constraint fields and never fabricates one", () => {
    const note = hintForPath(schema, "note") ?? "";
    expect(note).toContain("one of: draft, done");
    expect(note).toContain("format: date-time");
    expect(note).toContain("example: 2026-01-01");
    expect(note).not.toContain("\n");

    const count = hintForPath(schema, "count") ?? "";
    expect(count).toContain("min: 1");
    expect(count).toContain("max: 10");
    expect(count).not.toContain("example:");

    const cards = hintForPath(schema, "cards") ?? "";
    expect(cards).toContain("minItems: 1");
    expect(cards).toContain("maxItems: 5");
    expect(cards).toContain("items: object");

    const tags = hintForPath(schema, "tags") ?? "";
    expect(tags).toContain("items: string");
    expect(tags).toContain("items one of: x, y");

    expect(hintForPath(schema, "extra")).toContain("values: string");
    expect(JSON.stringify(guidanceForPaths(schema, ["note", "count", "cards", "tags", "extra", "opaqueExample"]))).not.toContain("do-not-log");
  });
});

describe("Effect Schema adapter", () => {
  const effectInput = Object.assign(() => {}, {
    ast: {
      _tag: "Objects",
      propertySignatures: [
        { name: "command", type: { _tag: "String", annotations: { description: "Shell command string to execute" } } },
        { name: "workdir", type: { _tag: "String", annotations: { description: "Working directory to execute the command in." } } },
        {
          name: "fields",
          type: {
            _tag: "Objects",
            propertySignatures: [{ name: "task", type: { _tag: "String" } }],
            indexSignatures: [],
          },
        },
        {
          name: "cards",
          type: {
            _tag: "Arrays",
            elements: [],
            rest: [{
              _tag: "Objects",
              propertySignatures: [{ name: "key", type: { _tag: "String" } }],
              indexSignatures: [],
            }],
          },
        },
        { name: "timeout", type: { _tag: "Number", annotations: null } },
        { name: "background", type: { _tag: "Boolean", annotations: null } },
      ],
      indexSignatures: [],
    },
  });
  const recordInput = Object.assign(() => {}, {
    ast: {
      _tag: "Objects",
      propertySignatures: [],
      indexSignatures: [{ parameter: { _tag: "String" }, type: { _tag: "String" } }],
    },
  });
  const unknownTag = Object.assign(() => {}, {
    ast: {
      _tag: "Objects",
      propertySignatures: [{ name: "when", type: { _tag: "DateTime" } }],
      indexSignatures: [],
    },
  });

  it("reads the host's Effect Schema AST as literal shape, without argument values", () => {
    expect(guidanceForPaths(effectInput, ["command", "timeout", "workdir"])).toEqual([
      { key: "command", type: "string", description: "Shell command string to execute" },
      { key: "timeout", type: "number" },
      { key: "workdir", type: "string", description: "Working directory to execute the command in." },
    ]);
    expect(hintForPath(effectInput, "command")).toBe("string — Shell command string to execute");
  });

  it("projects nested objects and arrays through the bounded descent", () => {
    expect(guidanceForPaths(effectInput, ["fields", "fields.task", "cards", "cards[0].key"])).toEqual([
      { key: "fields", type: "object" },
      { key: "fields.task", type: "string" },
      { key: "cards", type: "array" },
      { key: "cards[0].key", type: "string" },
    ]);
    expect(hintForPath(effectInput, "fields")).toBe("object");
    expect(hintForPath(effectInput, "fields.task")).toBe("string");
    expect(hintForPath(effectInput, "cards")).toBe("array — items: object");
  });

  it("marks an Effect record as open and invents no type for unknown tags", () => {
    const normalized = normalizeSchema(recordInput) as Record<string, unknown>;
    expect(normalized.type).toBe("object");
    expect(normalized.additionalProperties).toBeDefined();
    expect(normalized.additionalProperties).not.toBe(false);
    expect(guidanceForPaths(unknownTag, ["when"])).toEqual([{ key: "when" }]);
  });
});

describe("renderKeyList", () => {
  it("is the single, idempotent name-list formatter", () => {
    const values = ["zeta", "alpha", "alpha", "beta"];
    expect(renderKeyList(values)).toBe("alpha, beta, zeta");
    expect(renderKeyList(values)).toBe(toolKeyNames(values).join(", "));
    expect(renderKeyList(toolKeyNames(values))).toBe(renderKeyList(values));
    expect(renderKeyList(["do-not-log", "fields", "items", "list", "status"])).toBe("do-not-log, fields, items");
    expect(renderKeyList(["a", 42 as unknown as string])).toBe("a");
  });
});

// A schema's description and example are cut to MAX_DESCRIPTION_CHARS and the composed
// guidance to MAX_ENRICHMENT_CHARS. Both cuts used to land wherever the character count
// ran out, so a description with an emoji at the boundary kept a lone high surrogate —
// and that line is appended to the tool error the model reads, where a host writes the
// lone surrogate out as U+FFFD. The cut now stops at a code point boundary.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("code point cuts", () => {
  it("leaves no lone surrogate where a description or example is cut", () => {
    // One leading ASCII unit puts the cut inside a pair; an even count of emoji alone
    // would end the cut exactly between two of them and pass on the old code too.
    const padded = `a${"😀".repeat(200)}`;
    const schema = {
      type: "object",
      properties: {
        note: { type: "string", description: padded },
        example: { type: "string", examples: [padded] },
      },
    };

    const note = guidanceForPaths(schema, ["note"])[0];
    expect(note.description).toBeDefined();
    expect(note.description!.length).toBeLessThanOrEqual(MAX_DESCRIPTION_CHARS);
    expect(LONE_SURROGATE.test(note.description!)).toBe(false);

    const example = guidanceForPaths(schema, ["example"])[0];
    expect(LONE_SURROGATE.test(String(example.example))).toBe(false);

    expect(LONE_SURROGATE.test(hintForPath(schema, "note") ?? "")).toBe(false);
  });

  it("keeps a plain description cut exactly as before", () => {
    expect(codePointHead("x".repeat(500), MAX_DESCRIPTION_CHARS)).toBe("x".repeat(MAX_DESCRIPTION_CHARS));
    expect(codePointHead("abc", 120)).toBe("abc");
  });
});
