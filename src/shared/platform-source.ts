export const DEFAULT_PLATFORM_SOURCE = 'claude';
/** Grok Build runs the Claude Code plugin's hooks; its sessions are stored under this source (#6419). */
export const GROK_BUILD_PLATFORM_SOURCE = 'grok-build';

/** Exact platform names accepted by the Antigravity hook command. */
export function isAntigravityHookPlatform(platform: string): boolean {
  return ['antigravity-cli', 'antigravity', 'antigravity-app', 'antigravity-ide', 'agy'].includes(platform);
}

function sanitizeRawSource(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '-');
}

export function normalizePlatformSource(value?: string | null): string {
  if (!value) return DEFAULT_PLATFORM_SOURCE;

  const source = sanitizeRawSource(value);
  if (!source) return DEFAULT_PLATFORM_SOURCE;

  if (source === 'transcript') return 'codex';
  if (source.includes('codex')) return 'codex';
  if (source.includes('cursor')) return 'cursor';
  if (source.includes('claude')) return 'claude';
  if (source.includes('kimi')) return 'kimi';
  if (source === 'pi-mono') return 'pi';
  // Exact tokens only: a substring match on "agy" would catch unrelated names.
  if (isAntigravityHookPlatform(source) || source.startsWith('antigravity-')) return 'antigravity-cli';

  return source;
}

export function normalizePlatformSourceOrNull(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  return normalizePlatformSource(value);
}

/** Preserve caller provenance and leave invalid metadata for the route to reject. */
export function withDefaultPlatformSource(metadata: Record<string, unknown> | undefined, source?: string) {
  if (!source?.trim() || metadata?.platformSource !== undefined) return metadata;
  if (metadata !== undefined && (!metadata || typeof metadata !== 'object' || Array.isArray(metadata))) return metadata;
  return { ...metadata, platformSource: normalizePlatformSource(source) };
}

export function sortPlatformSources(sources: string[]): string[] {
  const priority = ['claude', 'codex', 'antigravity-cli', 'cursor', 'kimi'];

  return [...sources].sort((a, b) => {
    const aPriority = priority.indexOf(a);
    const bPriority = priority.indexOf(b);

    if (aPriority !== -1 || bPriority !== -1) {
      if (aPriority === -1) return 1;
      if (bPriority === -1) return -1;
      return aPriority - bPriority;
    }

    return a.localeCompare(b);
  });
}
