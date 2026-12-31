import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { formatWorkerMcpResponse } from '../../src/servers/mcp-text-format.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { MAX_STORED_PROMPT_CHARS } from '../../src/services/sqlite/prompt-storage.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SearchManager } from '../../src/services/worker/SearchManager.js';
import { FormattingService } from '../../src/services/worker/FormattingService.js';
import { TimelineService } from '../../src/services/worker/TimelineService.js';

const PROJECT = 'mixed-timeline';
const EPOCH = Date.UTC(2026, 10, 1);

describe('timeline context outside observation history', () => {
  let store: SessionStore;
  let manager: SearchManager;
  let sequence: number;

  function session(project = PROJECT, platform = 'claude') {
    const content = `content-${++sequence}`;
    const memory = `memory-${sequence}`;
    const id = store.createSDKSession(content, project, 'Initial request', undefined, platform);
    store.ensureMemorySessionIdRegistered(id, memory);
    return { content, memory, id, project };
  }

  function prompt(owner: ReturnType<typeof session>, label: string, offset: number) {
    return store.saveUserPrompt(owner.content, ++sequence, label, owner.id, undefined, undefined, EPOCH + offset);
  }

  function summary(owner: ReturnType<typeof session>, label: string, offset: number) {
    return store.storeSummary(owner.memory, owner.project, {
      request: label, investigated: '', learned: '', completed: '', next_steps: '', notes: null,
    }, 1, 0, EPOCH + offset).id;
  }

  async function timeline(anchor: string | number, extra: Record<string, unknown> = {}) {
    const result = await manager.timeline({ anchor, project: PROJECT, depth_before: 1, depth_after: 1, ...extra });
    expect(result.isError).not.toBe(true);
    return result.content[0].text as string;
  }

  beforeEach(() => {
    ModeManager.getInstance().loadMode('code');
    store = new SessionStore(':memory:');
    manager = new SearchManager(new SessionSearch(store.db), store, null, new FormattingService(), new TimelineService());
    sequence = 0;
  });

  afterEach(() => store.close());

  it('opens only the selected summary after a search matches its body', async () => {
    const owner = session();
    const saved = {
      request: 'Payment retries', investigated: 'Duplicate charges', learned: 'Replay needs a stable key',
      completed: 'Implemented idempotency', next_steps: 'Run replay tests', notes: 'Keep the schema',
    };
    const selected = store.storeSummary(owner.memory, PROJECT, saved, 1, 0, EPOCH).id;
    const other = store.storeSummary(session().memory, PROJECT, {
      ...saved, request: 'Rollback', completed: '', next_steps: 'Check migration rollback',
    }, 1, 0, EPOCH).id;

    const index = (await manager.search({ project: PROJECT, query: 'idempotency' })).content[0].text;
    expect(index).toContain(`#S${selected}`);
    expect(index).not.toContain('Run replay tests');

    const body = await timeline(`#S${selected}`, { depth_before: 0, depth_after: 0 });
    expect(body).toContain(`#S${other}`);
    expect(body).toContain('Completed: Implemented idempotency');
    expect(body).toContain('Next steps: Run replay tests');
    expect(body).toContain('Investigated: Duplicate charges');
    expect(body).toContain('Learned: Replay needs a stable key');
    expect(body).toContain('Notes: Keep the schema');
    expect(body).not.toContain('Check migration rollback');
    const alternate = await timeline(`S${other}`);
    expect(alternate).toContain('Next steps: Check migration rollback');
    expect(alternate).not.toContain('Run replay tests');
    expect(await timeline(new Date(EPOCH).toISOString())).not.toContain('Run replay tests');
  });

  it('opens only the selected prompt when two sessions have the same turn number and timestamp', async () => {
    const claude = session();
    const codex = session(PROJECT, 'codex');
    const prefix = 'Review the payment retry logic. '.repeat(5);
    const other = store.saveUserPrompt(claude.content, 1, prefix + 'Check the rollback', claude.id, undefined, undefined, EPOCH);
    const selected = store.saveUserPrompt(codex.content, 1, prefix + 'Verify\nidempotency', codex.id, undefined, undefined, EPOCH);

    const index = (await manager.search({ project: PROJECT, query: 'idempotency' })).content[0].text;
    expect(index).toContain(`#P${selected}`);
    expect(index).not.toContain('Verify');
    const body = await timeline(`#P${selected}`, { depth_before: 0, depth_after: 0 });
    const references = [...body.matchAll(/User Prompt (#[A-Z]?\d+)/g)].map(match => match[1]);
    expect(references).toEqual([`#P${selected}`, `#P${other}`]);
    expect(body).toContain('Verify idempotency');
    expect(body).not.toContain('Check the rollback');
    const alternate = await timeline(references[1]);
    expect(alternate).toContain('Check the rollback');
    expect(alternate).not.toContain('Verify idempotency');
    expect(await timeline(new Date(EPOCH).toISOString())).not.toContain('Verify idempotency');
  });

  it('keeps a late prompt readable when a tied group exceeds the MCP response budget', async () => {
    const owner = session();
    for (let i = 0; i < 100; i++) prompt(owner, '中'.repeat(100), 0);
    const selected = prompt(owner, 'Read the last request', 0);
    const result = await manager.timeline({ project: PROJECT, anchor: `P${selected}`, depth_before: 0, depth_after: 0 });
    const text = formatWorkerMcpResponse('context', result).content[0].text;
    expect(result.content[0].text).toContain('**Items:** 101');
    expect(text).toContain('Response shortened');
    expect(text).toContain(`User Prompt #P${selected}`);
    expect(text).toContain('Read the last request');
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(32 * 1024);
  });

  it('applies the storage limit and strips private blocks before expanding a legacy import', async () => {
    const owner = session();
    const { id } = store.importUserPrompt({
      content_session_id: owner.content, session_db_id: owner.id, prompt_number: 1,
      prompt_text: 'Check <private>hidden</private>' + '🧪'.repeat(MAX_STORED_PROMPT_CHARS),
      created_at_epoch: EPOCH, created_at: new Date(EPOCH).toISOString(),
    });
    const text = (await timeline(`P${id}`)).split('\n').find(line => line.startsWith('> '))!.slice(2);
    expect(text).toStartWith('Check 🧪');
    expect(text).toEndWith('🧪…');
    expect(text.length).toBeLessThanOrEqual(MAX_STORED_PROMPT_CHARS);
  });

  it('shows long fields in full, on one line each, and leaves out empty ones', async () => {
    const owner = session();
    const id = store.storeSummary(owner.memory, PROJECT, {
      request: 'Large summary', investigated: '', learned: '', completed: 'a\n' + '🧪'.repeat(5000) + ' END',
      next_steps: 'Verify the migration', notes: null,
    }, 1, 0, EPOCH).id;
    const body = await timeline(`S${id}`);
    expect(body).toContain('> Completed: a ' + '🧪'.repeat(5000) + ' END');
    expect(body).not.toContain('Investigated:');
    expect(body).not.toContain('Notes:');
    expect(body).toContain('Next steps: Verify the migration');
  });

  it('keeps prompts and summary requests with line breaks on one line each', async () => {
    const owner = session();
    prompt(owner, 'Fix this error:\r\n```\nTypeError: rate is undefined\n```', 1000);
    prompt(owner, 'a'.repeat(60) + '\n\n' + 'b'.repeat(60), 2000);
    const anchor = summary(owner, 'Fix the tax total\nand update the docs', 3000);
    const body = await timeline(`S${anchor}`, { depth_before: 2 });
    expect(body).toContain('> Fix this error: ``` TypeError: rate is undefined ```\n');
    expect(body).toContain(`> ${'a'.repeat(60)} ${'b'.repeat(39)}...\n`);
    expect(body).toContain(`**🎯 #S${anchor}** Fix the tax total and update the docs (`);
  });

  it('keeps a title with a line break on the anchor line of a query timeline', async () => {
    const owner = session();
    const id = store.storeObservation(owner.memory, PROJECT, {
      type: 'bugfix', title: 'Tax was missing\nfor EU orders', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, EPOCH).id;
    const result = await manager.timeline({ query: 'missing', project: PROJECT });
    expect(result.content[0].text).toContain(`**Anchor:** Observation #${id} - Tax was missing for EU orders\n`);
  });

  it('includes nearby prompts and summaries around a summary when no observations exist', async () => {
    const owner = session();
    prompt(owner, 'FarEarlierPrompt', 1000);
    prompt(owner, 'NearestEarlierPrompt', 2000);
    const anchor = summary(owner, 'AnchorSummary', 3000);
    summary(owner, 'NearestLaterSummary', 4000);
    prompt(owner, 'FarLaterPrompt', 5000);
    const body = await timeline(`S${anchor}`);
    expect(body).toContain('NearestEarlierPrompt');
    expect(body).toContain('AnchorSummary');
    expect(body).toContain('NearestLaterSummary');
    expect(body).not.toContain('FarEarlierPrompt');
    expect(body).not.toContain('FarLaterPrompt');
    expect(body).toContain('**Items:** 3');
  });

  it('returns the requested neighbors around a timestamp in prompt-only history', async () => {
    const owner = session();
    for (const offset of [1000, 2000, 4000, 5000]) prompt(owner, `PromptAt${offset}`, offset);
    const body = await timeline(new Date(EPOCH + 3000).toISOString());
    expect(body).toContain('PromptAt2000');
    expect(body).toContain('PromptAt4000');
    expect(body).not.toContain('PromptAt1000');
    expect(body).not.toContain('PromptAt5000');
    expect(body).toContain('**Items:** 2');
  });

  it('includes records before the first and after the last observation', async () => {
    const owner = session();
    prompt(owner, 'PromptBeforeObservation', 2000);
    const anchor = store.storeObservation(owner.memory, owner.project, {
      type: 'discovery', title: 'OnlyObservation', subtitle: null, narrative: null,
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, EPOCH + 3000).id;
    summary(owner, 'SummaryAfterObservation', 4000);
    const body = await timeline(anchor);
    expect(body).toContain('PromptBeforeObservation');
    expect(body).toContain('OnlyObservation');
    expect(body).toContain('SummaryAfterObservation');
    expect(body).toContain('**Items:** 3');
  });

  it('applies project and platform scope to non-observation boundaries', async () => {
    const owner = session(PROJECT, 'codex');
    prompt(owner, 'ScopedEarlierPrompt', 1000);
    summary(owner, 'ScopedLaterSummary', 5000);
    const otherProject = session('unrelated-project', 'codex');
    prompt(otherProject, 'ForeignProjectPrompt', 2000);
    summary(otherProject, 'ForeignProjectSummary', 4000);
    const otherPlatform = session(PROJECT, 'claude');
    prompt(otherPlatform, 'ForeignPlatformPrompt', 2500);
    summary(otherPlatform, 'ForeignPlatformSummary', 3500);
    const body = await timeline(new Date(EPOCH + 3000).toISOString(), { platformSource: 'codex' });
    expect(body).toContain('ScopedEarlierPrompt');
    expect(body).toContain('ScopedLaterSummary');
    expect(body).not.toContain('Foreign');
    expect(body).toContain('**Items:** 2');
  });

  it('keeps the exact-epoch group with zero depth', async () => {
    const owner = session();
    prompt(owner, 'EarlierPrompt', 2000);
    const anchor = summary(owner, 'TiedSummary', 3000);
    prompt(owner, 'TiedPrompt', 3000);
    summary(owner, 'LaterSummary', 4000);
    const body = await timeline(`S${anchor}`, { depth_before: 0, depth_after: 0 });
    expect(body).toContain('TiedSummary');
    expect(body).toContain('TiedPrompt');
    expect(body).not.toContain('EarlierPrompt');
    expect(body).not.toContain('LaterSummary');
    expect(body).toContain('**Items:** 2');
  });
});
