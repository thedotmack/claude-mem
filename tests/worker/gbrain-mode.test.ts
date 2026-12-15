import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';
import { logger } from '../../src/utils/logger.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { validateMode } from '../../src/services/domain/mode-validation.js';
import { platformModeId, resolveSessionMode } from '../../src/services/worker/session/session-mode.js';
import { parseAgentXml } from '../../src/sdk/parser.js';
import { buildInitPrompt, buildObserverSystemPrompt } from '../../src/sdk/prompts.js';
import { sessionContextMode } from '../../src/services/worker/session/recycle-conversation.js';
import { contextModeOptions } from '../../src/services/worker/http/routes/SearchRoutes.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

/**
 * `claude-mem gbrain import` sends GBrain pages to the worker as platform
 * `gbrain`. Those sessions use the gbrain mode unless a project or GStack mode
 * applies, and the worker-wide mode stays as it was.
 */

const GBRAIN_TYPES = ['person', 'company', 'project', 'meeting', 'decision', 'idea', 'fact'];
const GBRAIN_CONCEPTS = ['relationship', 'timeline', 'money', 'plan', 'open-question', 'source'];

let spies: ReturnType<typeof spyOn>[] = [];

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

beforeEach(() => {
  spies = (['info', 'debug', 'warn', 'error'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
});

describe('gbrain mode for GBrain import sessions', () => {
  it('is a complete mode file', () => {
    const file = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'plugin', 'modes', 'gbrain.json'), 'utf8'));
    expect(validateMode(file)).toEqual([]);
    expect(file.observation_types.map((type: { id: string }) => type.id)).toEqual(GBRAIN_TYPES);
    expect(file.observation_concepts.map((concept: { id: string }) => concept.id)).toEqual(GBRAIN_CONCEPTS);
  });

  it('maps the gbrain platform to the gbrain mode, beside iMessage', () => {
    expect(platformModeId('gbrain')).toBe('gbrain');
    expect(platformModeId('imessage')).toBe('group-chat');
    expect(platformModeId('claude')).toBeNull();
  });

  it('gives a GBrain session the gbrain mode without changing the global mode', () => {
    const mode = resolveSessionMode({ platformSource: 'gbrain' });
    expect(mode.id).toBe('gbrain');
    expect(mode.observation_types.map(type => type.id)).toEqual(GBRAIN_TYPES);
    expect(ModeManager.getInstance().getActiveModeId()).toBe('code');
  });

  it('lets a project or GStack mode win over the platform mode', () => {
    expect(resolveSessionMode({ platformSource: 'gbrain', modeOverride: 'code--chill' }).id).toBe('code--chill');
    expect(resolveSessionMode({ platformSource: 'gbrain', modeOverride: 'gbrain' }).id).toBe('gbrain');
  });

  it('prompts a GBrain session as a page reader, keeping the skip contract', () => {
    const mode = resolveSessionMode({ platformSource: 'gbrain' });
    const init = buildInitPrompt('gbrain', 'gbrain-1', 'Read these GBrain pages', mode);
    expect(init).toContain('<type>[ person | company | project | meeting | decision | idea | fact ]</type>');
    expect(mode.prompts.skip_guidance).toContain('<skip_summary reason="noise" />');
    expect(mode.prompts.skip_guidance).not.toContain('empty response only');
    expect(mode.prompts.skip_guidance).not.toContain('No output necessary');
    expect(mode.prompts.skip_guidance).toContain('NEVER RECORD');
    expect(mode.prompts.recording_focus).toContain('slug');
    expect(buildObserverSystemPrompt(mode).length).toBeGreaterThan(0);
  });

  it('falls back to a gbrain type, not a code type, for a GBrain observation with no type', () => {
    const xml = '<observation><title>Jane Doe</title><narrative>Head of partnerships at Acme.</narrative></observation>';
    const asPage = parseAgentXml(xml, 'gbrain-1', resolveSessionMode({ platformSource: 'gbrain' }));
    expect(asPage.valid && asPage.observations[0].type).toBe('person');
  });

  it('briefs a restarted GBrain observer and renders its context in the gbrain mode', () => {
    expect(sessionContextMode({ platformSource: 'gbrain' } as ActiveSession).mode?.id).toBe('gbrain');
    const context = contextModeOptions(undefined, 'gbrain');
    expect(context.mode?.id).toBe('gbrain');
    expect([...context.config.observationTypes]).toEqual(expect.arrayContaining(GBRAIN_TYPES));
    expect(context.globalMode.id).toBe('code');
  });
});
