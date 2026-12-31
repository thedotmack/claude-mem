import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '../../src/utils/logger.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { platformModeId, resolveSessionMode } from '../../src/services/worker/session/session-mode.js';
import { parseAgentXml } from '../../src/sdk/parser.js';
import { buildInitPrompt, buildObserverSystemPrompt } from '../../src/sdk/prompts.js';
import { sessionContextMode } from '../../src/services/worker/session/recycle-conversation.js';
import { contextModeOptions } from '../../src/services/worker/http/routes/SearchRoutes.js';
import { filterEachModeToItsIds } from '../../src/services/context/ContextConfigLoader.js';
import type { ActiveSession } from '../../src/services/worker-types.js';

/**
 * The iMessage observer watches group chats, not coding work. Its sessions use
 * the group-chat mode unless a project or GStack mode applies, and the
 * worker-wide mode stays as it was.
 */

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

describe('group-chat mode for iMessage sessions', () => {
  it('maps the iMessage platform to group-chat and nothing else', () => {
    expect(platformModeId('imessage')).toBe('group-chat');
    expect(platformModeId('claude')).toBeNull();
    expect(platformModeId('codex')).toBeNull();
    expect(platformModeId('constructor')).toBeNull();
    expect(platformModeId(undefined)).toBeNull();
    expect(platformModeId('')).toBeNull();
  });

  it('gives an iMessage session the group-chat mode without changing the global mode', () => {
    const mode = resolveSessionMode({ platformSource: 'imessage' });
    expect(mode.id).toBe('group-chat');
    expect(mode.observation_types.map(type => type.id)).toEqual(
      ['decision', 'commitment', 'request', 'access_request', 'plan', 'idea', 'update', 'shared'],
    );
    expect(ModeManager.getInstance().getActiveModeId()).toBe('code');
  });

  it('lets a project or GStack mode win over the platform mode', () => {
    expect(resolveSessionMode({ platformSource: 'imessage', modeOverride: 'code--chill' }).id).toBe('code--chill');
  });

  it('gives every other session the global mode', () => {
    const global = ModeManager.getInstance().getActiveMode();
    expect(resolveSessionMode({ platformSource: 'claude' })).toBe(global);
    expect(resolveSessionMode({})).toBe(global);
    expect(resolveSessionMode(null)).toBe(global);
  });

  it('prompts a group-chat session as a chat observer, keeping the skip contract', () => {
    const mode = resolveSessionMode({ platformSource: 'imessage' });
    const init = buildInitPrompt('agi-irl', 'chat-1', 'Group chat AGI IRL', mode);
    expect(init).toContain('<type>[ decision | commitment | request | access_request | plan | idea | update | shared ]</type>');
    expect(mode.prompts.skip_guidance).toContain('<skip_summary reason="noise" />');
    expect(mode.prompts.skip_guidance).toContain('NEVER RECORD');
    expect(buildObserverSystemPrompt(mode).length).toBeGreaterThan(0);
  });

  it('falls back to a group-chat type, not a code type, for an iMessage observation with no type', () => {
    const xml = '<observation><title>Launch date set</title><narrative>Me: "We launch Friday."</narrative></observation>';
    const asChat = parseAgentXml(xml, 'chat-1', resolveSessionMode({ platformSource: 'imessage' }));
    const asCode = parseAgentXml(xml, 'chat-1');
    expect(asChat.valid && asChat.observations[0].type).toBe('decision');
    expect(asCode.valid && asCode.observations[0].type).toBe(
      ModeManager.getInstance().getActiveMode().observation_types[0].id,
    );
  });

  it('briefs a restarted iMessage observer in group-chat, so its earlier notes are not filtered out', () => {
    const chat = sessionContextMode({ platformSource: 'imessage' } as ActiveSession);
    expect(chat.mode?.id).toBe('group-chat');
    expect([...chat.config!.observationTypes]).toEqual(
      expect.arrayContaining(['decision', 'commitment', 'request', 'access_request', 'plan', 'idea', 'update', 'shared']),
    );
    expect(sessionContextMode({ platformSource: 'claude' } as ActiveSession)).toEqual({});
  });

  it('includes an iMessage project\'s chat notes in its session-start context, and earlier code-mode notes too', () => {
    const chat = contextModeOptions(undefined, 'imessage');
    expect(chat.mode?.id).toBe('group-chat');
    const types = [...chat.config.observationTypes];
    expect(types).toEqual(expect.arrayContaining(['decision', 'commitment', 'shared', 'bugfix']));
    // Other platforms read the global mode (widened with the GStack types).
    const code = contextModeOptions(undefined, 'claude');
    expect(code.mode?.id ?? code.globalMode.id).toBe('code');
    expect([...code.config.observationTypes]).not.toContain('shared');
    expect(chat.globalMode.id).toBe('code');
    expect(contextModeOptions('code--chill', 'imessage').mode?.id).toBe('code--chill');
  });

  it('keeps chat notes when the context filter names only coding types', () => {
    const code = ['bugfix', 'feature', 'decision'];
    const chat = ['decision', 'commitment', 'shared'];
    // Narrowed for the coding mode: the chat mode keeps its full list.
    expect([...filterEachModeToItsIds('TYPES', 'bugfix', [chat, code])].sort())
      .toEqual(['bugfix', 'commitment', 'decision', 'shared']);
    // The documented coding filter shares `decision` with the chat mode; the
    // chat mode still keeps every chat type.
    expect([...filterEachModeToItsIds('TYPES', 'bugfix,decision', [chat, code])].sort())
      .toEqual(['bugfix', 'commitment', 'decision', 'shared']);
    // An id both modes have, and nothing else, narrows both.
    expect([...filterEachModeToItsIds('TYPES', 'decision', [chat, code])]).toEqual(['decision']);
    // Nothing configured: every id.
    expect(filterEachModeToItsIds('TYPES', '', [chat, code]).size).toBe(5);
    // One mode: the same as before.
    expect([...filterEachModeToItsIds('TYPES', 'bugfix,nope', [code])]).toEqual(['bugfix']);
    // A mode inside a wider one (code beside code--gstack) is narrowed by the
    // wider one, so naming only the wider mode's extra id still excludes the rest.
    const gstack = [...code, 'shipped'];
    expect([...filterEachModeToItsIds('TYPES', 'shipped', [code, gstack])]).toEqual(['shipped']);
    expect([...filterEachModeToItsIds('TYPES', 'shipped', [gstack, code])]).toEqual(['shipped']);
    expect(filterEachModeToItsIds('TYPES', '', [code, gstack]).size).toBe(gstack.length);
    // Two modes with the same ids act as one.
    expect([...filterEachModeToItsIds('TYPES', 'bugfix', [code, [...code]])]).toEqual(['bugfix']);
  });
});
