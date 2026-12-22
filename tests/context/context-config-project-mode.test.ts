import { beforeAll, describe, expect, it } from 'bun:test';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { loadContextConfig } from '../../src/services/context/ContextConfigLoader.js';

/**
 * #1468: session-start memory shows the kinds of notes a project records, so a
 * GStack project gets its strategic notes back, not only the code ones.
 */

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

describe('loadContextConfig with a project mode', () => {
  it('uses the global mode when the project picked none', () => {
    expect(loadContextConfig().observationTypes.has('shipped')).toBe(false);
  });

  it("uses the project's mode types", () => {
    const gstack = ModeManager.getInstance().resolveMode('gstack');
    const config = loadContextConfig(gstack);
    expect(config.observationTypes.has('scope-decision')).toBe(true);
    expect(config.observationTypes.has('bugfix')).toBe(false);
  });

  it('adds the types a session may have recorded after switching to GStack', () => {
    const modes = ModeManager.getInstance();
    const config = loadContextConfig(undefined, [modes.resolveMode('code--gstack')]);
    for (const type of ['bugfix', 'shipped', 'eureka']) expect(config.observationTypes.has(type)).toBe(true);
  });
});
