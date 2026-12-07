/**
 * Canonical settings boundary for the OpenRouter slot rename.
 *
 * Every setting that used to be read as `CLAUDE_MEM_OPENROUTER_*` also has a
 * canonical `CLAUDE_MEM_OPENROUTER_SLOT_*` spelling. This module owns the nine
 * pairs so readers and writers can cross the boundary without re-typing names:
 * reads accept either spelling (canonical first), writes keep mirroring the
 * legacy key until the aliases are retired.
 *
 * Pure helpers only: no imports, no filesystem or env access beyond the `env`
 * argument, and no caller's object is mutated.
 */

const OPENROUTER_LEGACY_SETTINGS = [
  'CLAUDE_MEM_OPENROUTER_API_KEY',
  'CLAUDE_MEM_OPENROUTER_API_KEYS',
  'CLAUDE_MEM_OPENROUTER_MODEL',
  'CLAUDE_MEM_OPENROUTER_BASE_URL',
  'CLAUDE_MEM_OPENROUTER_TEMPERATURE',
  'CLAUDE_MEM_OPENROUTER_SITE_URL',
  'CLAUDE_MEM_OPENROUTER_APP_NAME',
  'CLAUDE_MEM_OPENROUTER_EXTRA_BODY',
  'CLAUDE_MEM_OPENROUTER_REASONING_EFFORT',
] as const;

export type OpenRouterLegacySetting = (typeof OPENROUTER_LEGACY_SETTINGS)[number];

export type OpenRouterCanonicalSetting = `CLAUDE_MEM_OPENROUTER_SLOT_${
  OpenRouterLegacySetting extends `CLAUDE_MEM_OPENROUTER_${infer Slot}` ? Slot : never
}`;

export const OPENROUTER_SLOT_ALIASES: Readonly<
  Record<OpenRouterLegacySetting, OpenRouterCanonicalSetting>
> = Object.freeze({
  CLAUDE_MEM_OPENROUTER_API_KEY: 'CLAUDE_MEM_OPENROUTER_SLOT_API_KEY',
  CLAUDE_MEM_OPENROUTER_API_KEYS: 'CLAUDE_MEM_OPENROUTER_SLOT_API_KEYS',
  CLAUDE_MEM_OPENROUTER_MODEL: 'CLAUDE_MEM_OPENROUTER_SLOT_MODEL',
  CLAUDE_MEM_OPENROUTER_BASE_URL: 'CLAUDE_MEM_OPENROUTER_SLOT_BASE_URL',
  CLAUDE_MEM_OPENROUTER_TEMPERATURE: 'CLAUDE_MEM_OPENROUTER_SLOT_TEMPERATURE',
  CLAUDE_MEM_OPENROUTER_SITE_URL: 'CLAUDE_MEM_OPENROUTER_SLOT_SITE_URL',
  CLAUDE_MEM_OPENROUTER_APP_NAME: 'CLAUDE_MEM_OPENROUTER_SLOT_APP_NAME',
  CLAUDE_MEM_OPENROUTER_EXTRA_BODY: 'CLAUDE_MEM_OPENROUTER_SLOT_EXTRA_BODY',
  CLAUDE_MEM_OPENROUTER_REASONING_EFFORT: 'CLAUDE_MEM_OPENROUTER_SLOT_REASONING_EFFORT',
});

const CANONICAL_TO_LEGACY: Readonly<Record<string, OpenRouterLegacySetting>> = Object.freeze(
  Object.fromEntries(
    Object.entries(OPENROUTER_SLOT_ALIASES).map(([legacy, canonical]) => [
      canonical,
      legacy as OpenRouterLegacySetting,
    ]),
  ) as Record<string, OpenRouterLegacySetting>,
);

/** Returns the canonical spelling for a legacy key, or the key unchanged. */
export function canonicalSettingKey(key: string): string {
  return Object.hasOwn(OPENROUTER_SLOT_ALIASES, key)
    ? OPENROUTER_SLOT_ALIASES[key as OpenRouterLegacySetting]
    : key;
}

/**
 * Shallow copy where each missing canonical key receives the legacy value.
 * A present canonical value (including `''`, `null` or `false`) always wins,
 * and legacy keys are never removed.
 */
export function withCanonicalAliases(flat: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...flat };
  for (const [legacy, canonical] of Object.entries(OPENROUTER_SLOT_ALIASES)) {
    if (copy[canonical] === undefined && copy[legacy] !== undefined) {
      copy[canonical] = copy[legacy];
    }
  }
  return copy;
}

/** Shallow copy without the nine legacy keys. */
export function withoutLegacyAliases(flat: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...flat };
  for (const legacy of OPENROUTER_LEGACY_SETTINGS) {
    delete copy[legacy];
  }
  return copy;
}

/**
 * Shallow copy where each legacy key mirrors a defined canonical value.
 * An empty canonical string is a defined value and is mirrored; a stale
 * legacy value is kept when the canonical one is absent.
 */
export function withLegacyMirrors(flat: Record<string, unknown>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...flat };
  for (const [legacy, canonical] of Object.entries(OPENROUTER_SLOT_ALIASES)) {
    if (copy[canonical] !== undefined) {
      copy[legacy] = copy[canonical];
    }
  }
  return copy;
}

/** Own-property env read; an inherited key is never treated as an override. */
function readEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  return Object.hasOwn(env, key) ? env[key] : undefined;
}

/**
 * Reads `env[canonical]` then `env[legacy]`, accepting either spelling as the
 * argument. Only own properties count (an inherited `constructor` is not a
 * setting). Distinguishes `undefined` from `''`: an empty canonical value is
 * an override and is returned as-is.
 */
export function resolveAliasedEnv(key: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const canonical = canonicalSettingKey(key);
  const canonicalValue = readEnv(env, canonical);
  if (canonicalValue !== undefined) {
    return canonicalValue;
  }
  const legacy = Object.hasOwn(CANONICAL_TO_LEGACY, canonical)
    ? CANONICAL_TO_LEGACY[canonical]
    : key;
  return readEnv(env, legacy);
}

/** True when either spelling is present in the env, empty string included. */
export function hasAliasedEnvOverride(key: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveAliasedEnv(key, env) !== undefined;
}
