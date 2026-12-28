import { describe, expect, it } from 'bun:test';
import { buildHardenedSdkOptions } from '../../src/sdk/hardened-options.js';
import { existsSync } from 'fs';
import { OBSERVER_SESSIONS_DIR } from '../../src/shared/paths.js';

describe('buildHardenedSdkOptions thinking policy', () => {
  const build = (
    source: 'Observer' | 'KnowledgeAgent' | 'TopOfMind',
    model = 'claude-haiku-4-5',
    env: NodeJS.ProcessEnv = {},
  ) =>
    buildHardenedSdkOptions({
      source,
      model,
      env,
      pathToClaudeCodeExecutable: '/usr/bin/claude',
    });
  /** The env that only the Haiku thinking pin adds to the child's --settings. */
  const pinnedEnv = (opts: ReturnType<typeof build>): unknown => JSON.parse(opts.settings as string).env;

  it('disables thinking for Observer sessions', () => {
    const opts = build('Observer');
    expect(opts.thinking).toEqual({ type: 'disabled' });
    // `thinkingConfig` is the SDK's internal transport field; query() ignores it
    // when passed as an option, so setting it silently leaves thinking on.
    expect('thinkingConfig' in opts).toBe(false);
    expect(pinnedEnv(opts)).toBeUndefined();
  });

  it('disables thinking for the top-of-mind question, which the prompt waits for', () => {
    expect(build('TopOfMind').thinking).toEqual({ type: 'disabled' });
  });

  it.each(['haiku', 'haiku[1m]', 'claude-haiku-5-5', 'claude-haiku-5-5[1M]', 'claude-haiku-5-5-20261001'])('disables thinking in the CLI and on the wire for %s', model => {
    const opts = build('Observer', model);
    expect(opts.model).toBe(model);
    expect(pinnedEnv(opts)).toEqual({
      CLAUDE_CODE_DISABLE_THINKING: '1',
      CLAUDE_CODE_EXTRA_BODY: '{"thinking":{"type":"disabled"}}',
    });
    expect(opts.env?.CLAUDE_CODE_DISABLE_THINKING).toBeUndefined();
    expect(opts.env?.CLAUDE_CODE_EXTRA_BODY).toBeUndefined();
    expect(pinnedEnv(build('KnowledgeAgent', model))).toBeUndefined();
  });

  it('ignores the helper model override when resolving the main Haiku alias', () => {
    const env = { ANTHROPIC_SMALL_FAST_MODEL: 'claude-haiku-4-5' };
    expect(pinnedEnv(build('Observer', 'haiku', env))).toBeDefined();
  });

  it('recognizes a Haiku 5.5 override with a context suffix', () => {
    const env = { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-5-5[1m]' };
    expect(pinnedEnv(build('Observer', 'haiku', env))).toBeDefined();
  });

  it.each(['claude-haiku-5-5-preview', 'claude-haiku-5-5-2026', 'claude-haiku-5'])('leaves %s to the CLI', model => {
    expect(pinnedEnv(build('Observer', model))).toBeUndefined();
  });

  it('lets the SDK handle thinking for a Haiku alias pinned to a custom model', () => {
    const env = { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'custom-haiku' };
    const opts = build('Observer', 'haiku[1m]', env);
    expect(opts.thinking).toEqual({ type: 'disabled' });
    expect(pinnedEnv(opts)).toBeUndefined();
    expect(opts.env).toEqual(env);
  });

  it.each([
    { ANTHROPIC_BASE_URL: 'https://gateway.example.test' },
    { ANTHROPIC_BASE_URL: 'https://api.anthropic.com.gateway.example.test' },
    { CLAUDE_CODE_USE_BEDROCK: '1' },
    { CLAUDE_CODE_USE_VERTEX: '1' },
    { CLAUDE_CODE_USE_FOUNDRY: '1' },
  ])('leaves the CLI in charge of the wire format on a third-party endpoint (%j)', env => {
    const opts = build('Observer', 'claude-haiku-5-5', env);
    expect(opts.thinking).toEqual({ type: 'disabled' });
    expect(pinnedEnv(opts)).toBeUndefined();
  });

  it('pins Haiku thinking for the explicit native endpoint', () => {
    const env = { ANTHROPIC_BASE_URL: 'https://api.anthropic.com/' };
    expect(pinnedEnv(build('Observer', 'haiku', env))).toBeDefined();
  });

  it('defaults cwd to OBSERVER_SESSIONS_DIR, creates it, and honors an explicit cwd', () => {
    expect(build('Observer').cwd).toBe(OBSERVER_SESSIONS_DIR);
    expect(existsSync(OBSERVER_SESSIONS_DIR)).toBe(true);
    const explicit = buildHardenedSdkOptions({
      source: 'Observer',
      model: 'claude-haiku-4-5',
      env: {} as NodeJS.ProcessEnv,
      pathToClaudeCodeExecutable: '/usr/bin/claude',
      cwd: '/tmp/explicit-cwd',
    });
    expect(explicit.cwd).toBe('/tmp/explicit-cwd');
  });
});

describe('buildHardenedSdkOptions fork and cache lifetime (top-of-mind corpus)', () => {
  const base = { source: 'TopOfMind' as const, model: 'haiku', env: {}, pathToClaudeCodeExecutable: '/usr/bin/claude' };

  it('passes forkSession only together with resume', () => {
    expect(buildHardenedSdkOptions({ ...base, resume: 'head-1', forkSession: true })).toMatchObject({ resume: 'head-1', forkSession: true });
    expect('forkSession' in buildHardenedSdkOptions({ ...base, forkSession: true })).toBe(false);
    expect('forkSession' in buildHardenedSdkOptions({ ...base, resume: 'head-1' })).toBe(false);
  });

  it("puts promptCacheTtl in the child's own --settings, and nothing when unset", () => {
    const settings = (opts: ReturnType<typeof buildHardenedSdkOptions>) => JSON.parse(opts.settings as string) as Record<string, unknown>;
    expect(settings(buildHardenedSdkOptions({ ...base, promptCacheTtl: '1h' })).promptCacheTtl).toBe('1h');
    expect('promptCacheTtl' in settings(buildHardenedSdkOptions(base))).toBe(false);
    expect(settings(buildHardenedSdkOptions({ ...base, promptCacheTtl: '1h' })).crossSessionInbound).toBe('refuse');
  });
});
