import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logger } from '../../src/utils/logger.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { isValidModeId } from '../../src/services/domain/mode-validation.js';

/**
 * #1468 / #2037: a session can record in its own mode (the project's, or GStack's)
 * while the global CLAUDE_MEM_MODE stays loaded for everything else.
 */

const STRATEGIC_TYPES = ['scope-decision', 'demand-signal', 'design-choice', 'quality-gate', 'eureka', 'shipped'];
let warn: ReturnType<typeof spyOn>;

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

beforeEach(() => {
  warn = spyOn(logger, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
});

describe('ModeManager.resolveMode', () => {
  it('resolves another mode without changing the global one', () => {
    const modes = ModeManager.getInstance();
    const gstack = modes.resolveMode('code--gstack');
    expect(gstack.id).toBe('code--gstack');
    expect(modes.getActiveModeId()).toBe('code');
    expect(modes.getActiveMode().observation_types.map(type => type.id)).not.toContain('shipped');
  });

  it('gives two projects their own modes at the same time', () => {
    const modes = ModeManager.getInstance();
    const a = modes.resolveMode('code--gstack');
    const b = modes.resolveMode('code--chill');
    expect(a.id).toBe('code--gstack');
    expect(b.id).toBe('code--chill');
    expect(a.observation_types.map(type => type.id)).toEqual(expect.arrayContaining(STRATEGIC_TYPES));
    expect(b.observation_types.map(type => type.id)).not.toContain('shipped');
    // Cached: the same object comes back.
    expect(modes.resolveMode('code--gstack')).toBe(a);
  });

  it('returns the global mode for no id or the global id', () => {
    const modes = ModeManager.getInstance();
    expect(modes.resolveMode(undefined)).toBe(modes.getActiveMode());
    expect(modes.resolveMode('')).toBe(modes.getActiveMode());
    expect(modes.resolveMode('code')).toBe(modes.getActiveMode());
  });

  it('falls back to the global mode for a bad or missing mode, warning once', () => {
    const modes = ModeManager.getInstance();
    expect(modes.resolveMode('../code')).toBe(modes.getActiveMode());
    expect(modes.resolveMode('no-such-mode-1468')).toBe(modes.getActiveMode());
    expect(modes.resolveMode('no-such-mode-1468')).toBe(modes.getActiveMode());
    const missingWarnings = warn.mock.calls.filter(args => String(args[1]).includes('no-such-mode-1468'));
    expect(missingWarnings).toHaveLength(1);
  });
});

describe('GStack modes', () => {
  it('code--gstack keeps every code type and adds the strategic ones', () => {
    const modes = ModeManager.getInstance();
    const code = modes.getActiveMode().observation_types.map(type => type.id);
    const gstack = modes.resolveMode('code--gstack').observation_types.map(type => type.id);
    expect(gstack).toEqual(expect.arrayContaining([...code, ...STRATEGIC_TYPES]));
    expect(gstack).toHaveLength(code.length + STRATEGIC_TYPES.length);
  });

  it('gstack and gstack--chill record only the strategic layer', () => {
    const modes = ModeManager.getInstance();
    for (const id of ['gstack', 'gstack--chill']) {
      const mode = modes.resolveMode(id);
      expect(mode.id).toBe(id);
      expect(mode.observation_types.map(type => type.id)).toEqual(expect.arrayContaining(STRATEGIC_TYPES));
      expect(mode.observation_types.map(type => type.id)).not.toContain('bugfix');
    }
  });
});

describe('ModeManager.listModes', () => {
  it('lists the bundled modes, sorted, with valid ids', () => {
    const list = ModeManager.getInstance().listModes();
    const ids = list.map(mode => mode.id);
    expect(ids).toEqual(expect.arrayContaining(['code', 'code--gstack', 'gstack', 'gstack--chill']));
    expect(ids).toEqual([...ids].sort());
    expect(ids.every(isValidModeId)).toBe(true);
    expect(list.find(mode => mode.id === 'code--gstack')).toMatchObject({ source: 'bundled' });
  });
});

describe('isValidModeId', () => {
  it('accepts mode ids and inherited ids', () => {
    for (const id of ['code', 'code--gstack', 'code--gstack--chill', 'law-study--chill']) expect(isValidModeId(id)).toBe(true);
  });

  it('rejects paths, capitals, empty and overlong ids', () => {
    for (const id of ['', '../code', 'code/../x', 'Code', 'code--', '--code', 'a'.repeat(129), 7, null]) {
      expect(isValidModeId(id)).toBe(false);
    }
  });
});

describe('user mode files', () => {
  it('lists and loads a mode file saved with a UTF-8 BOM', () => {
    const previous = process.env.CLAUDE_MEM_MODES_DIR;
    const dir = mkdtempSync(join(tmpdir(), 'mode-bom-'));
    try {
      const code = JSON.parse(readFileSync(join(import.meta.dir, '../../plugin/modes/code.json'), 'utf-8'));
      writeFileSync(join(dir, 'bom-mode.json'), '\uFEFF' + JSON.stringify({ ...code, name: 'BOM mode' }));
      process.env.CLAUDE_MEM_MODES_DIR = dir;
      // The singleton read the environment at construction, so use a fresh manager.
      const modes: ModeManager = Reflect.construct(ModeManager, []);

      expect(modes.listModes().find(mode => mode.id === 'bom-mode')?.name).toBe('BOM mode');
      expect(modes.loadMode('bom-mode').name).toBe('BOM mode');
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_MODES_DIR;
      else process.env.CLAUDE_MEM_MODES_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
