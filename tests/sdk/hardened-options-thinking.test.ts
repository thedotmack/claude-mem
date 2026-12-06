import { describe, expect, it } from 'bun:test';
import { buildHardenedSdkOptions } from '../../src/sdk/hardened-options.js';
import { existsSync } from 'fs';
import { OBSERVER_SESSIONS_DIR } from '../../src/shared/paths.js';

describe('buildHardenedSdkOptions thinking policy', () => {
  const build = (
    source: 'Observer' | 'KnowledgeAgent',
    model = 'claude-haiku-4-5',
    env: NodeJS.ProcessEnv = {},
  ) =>
    buildHardenedSdkOptions({
      source,
      model,
      env,
      pathToClaudeCodeExecutable: '/usr/bin/claude',
    });

  it('disables thinking for Observer sessions', () => {
    const opts = build('Observer');
    expect(opts.thinking).toEqual({ type: 'disabled' });
    // `thinkingConfig` is the SDK's internal transport field; query() ignores it
    // when passed as an option, so setting it silently leaves thinking on.
    expect('thinkingConfig' in opts).toBe(false);
    expect(opts.settings).toBeUndefined();
  });

  it.each(['haiku', 'claude-haiku-5-5'])('disables thinking on the wire for %s', model => {
    const opts = build('Observer', model);
    expect(opts.model).toBe(model);
    expect(opts.settings).toBe(JSON.stringify({
      env: { CLAUDE_CODE_EXTRA_BODY: '{"thinking":{"type":"disabled"}}' },
    }));
    expect(opts.env?.CLAUDE_CODE_EXTRA_BODY).toBeUndefined();
    expect(build('KnowledgeAgent', model).settings).toBeUndefined();
  });

  it('lets the SDK handle thinking for a Haiku alias pinned to a custom model', () => {
    const env = { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'custom-haiku' };
    const opts = build('Observer', 'haiku', env);
    expect(opts.thinking).toEqual({ type: 'disabled' });
    expect(opts.settings).toBeUndefined();
    expect(opts.env).toEqual(env);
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
