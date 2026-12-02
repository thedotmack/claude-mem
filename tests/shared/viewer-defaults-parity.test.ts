import { describe, expect, it } from 'bun:test';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager';
import { DEFAULT_SETTINGS } from '../../src/ui/viewer/constants/settings';

// The viewer bundle keeps its own copy of the settings defaults so the client
// can render before it reads the worker. Every key it defines must exist in the
// one shared definition (SettingsDefaultsManager.DEFAULTS), and where both
// define a key the values must agree, so this second copy cannot drift the way
// the published docs and the OpenClaw installer did. CLAUDE_MEM_WORKER_PORT is
// the one documented exception: the viewer shows the derived default as a
// literal, while the worker derives it per data directory.
const DERIVED_PORT_KEY = 'CLAUDE_MEM_WORKER_PORT';

describe('viewer settings defaults', () => {
  it('defines no key the shared defaults do not have', () => {
    const shared = SettingsDefaultsManager.getAllDefaults();
    const viewerOnly = Object.keys(DEFAULT_SETTINGS).filter(key => !(key in shared));
    expect(viewerOnly).toEqual([]);
  });

  it('matches the shared defaults for every shared key', () => {
    const shared = SettingsDefaultsManager.getAllDefaults() as Record<string, string>;
    const mismatches = Object.entries(DEFAULT_SETTINGS)
      .filter(([key]) => key !== DERIVED_PORT_KEY && key in shared)
      .filter(([key, value]) => String(value) !== String(shared[key]))
      .map(([key, value]) => `${key}: viewer=${JSON.stringify(value)} shared=${JSON.stringify(shared[key])}`);
    expect(mismatches).toEqual([]);
  });
});
