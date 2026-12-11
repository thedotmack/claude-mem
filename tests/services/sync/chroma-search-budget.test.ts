import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  CHROMA_SEARCH_BUDGET_MS,
  getChromaSearchBudgetMs,
  resolveChromaSearchBudgetMs,
  withinSearchBudget,
} from '../../../src/services/sync/chroma-search-budget.js';
import {
  CHROMA_SEARCH_BUDGET_BOUNDS,
  MEMORY_SEARCH_CALLER_TIMEOUT_MS,
} from '../../../src/ui/memory-search-contract.js';
import { SettingsDefaultsManager } from '../../../src/shared/SettingsDefaultsManager.js';
import { ChromaUnavailableError } from '../../../src/services/worker/search/errors.js';

// #6323: a search stops waiting on Chroma at its shared deadline and falls back
// to SQLite/FTS5, but the read is not cancelled, so a slow-but-healthy
// chroma-mcp is never restarted for being slower than one search can wait.
describe('withinSearchBudget', () => {
  it('returns the read when it answers inside the budget', async () => {
    await expect(withinSearchBudget(async () => 'rows', Date.now() + 1_000)).resolves.toBe('rows');
  });

  it('stops waiting at the deadline with ChromaUnavailableError and leaves the read running', async () => {
    let settled = false;
    let finishRead!: (value: string) => void;
    const read = new Promise<string>(resolve => { finishRead = resolve; }).then(value => { settled = true; return value; });
    const startedAt = Date.now();

    await expect(withinSearchBudget(() => read, Date.now() + 50)).rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(settled).toBe(false);

    finishRead('late rows');
    await expect(read).resolves.toBe('late rows');
  });

  it('does not start another read once the deadline has passed', async () => {
    let started = false;
    await expect(withinSearchBudget(async () => { started = true; return 'rows'; }, Date.now() - 1))
      .rejects.toBeInstanceOf(ChromaUnavailableError);
    expect(started).toBe(false);
  });

  it('waits without a budget when the caller gives no deadline', async () => {
    await expect(withinSearchBudget(async () => 'rows', undefined)).resolves.toBe('rows');
  });

  it('does not leave an abandoned read rejection unhandled', async () => {
    let failRead!: (error: Error) => void;
    const read = new Promise<string>((_resolve, reject) => { failRead = reject; });
    await expect(withinSearchBudget(() => read, Date.now() + 20)).rejects.toBeInstanceOf(ChromaUnavailableError);
    failRead(new Error('chroma-mcp restarted'));
    await new Promise(resolve => setTimeout(resolve, 10));
  });
});

describe('resolveChromaSearchBudgetMs', () => {
  it('defaults to 20 s in settings and when unset', () => {
    expect(SettingsDefaultsManager.getAllDefaults().CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS).toBe('20000');
    expect(CHROMA_SEARCH_BUDGET_MS).toBe(20_000);
    expect(resolveChromaSearchBudgetMs(undefined)).toBe(20_000);
    expect(resolveChromaSearchBudgetMs('20000')).toBe(20_000);
  });

  it('accepts a value inside the bounds', () => {
    expect(resolveChromaSearchBudgetMs('12000')).toBe(12_000);
    expect(resolveChromaSearchBudgetMs('5000')).toBe(5_000);
    expect(resolveChromaSearchBudgetMs('25000')).toBe(25_000);
  });

  it('trims surrounding whitespace', () => {
    expect(resolveChromaSearchBudgetMs(' 7000 ')).toBe(7_000);
  });

  it('clamps an integer outside 5000..25000', () => {
    expect(resolveChromaSearchBudgetMs('100')).toBe(5_000);
    expect(resolveChromaSearchBudgetMs('120000')).toBe(25_000);
    expect(resolveChromaSearchBudgetMs('-1')).toBe(5_000);
  });

  it('falls back to the default for anything that is not an integer', () => {
    for (const raw of ['', ' ', 'abc', 'NaN', 'Infinity', '20abc', '1e4', '20000.5']) {
      expect(resolveChromaSearchBudgetMs(raw)).toBe(20_000);
    }
  });

  it('keeps the largest budget below the time the viewer and other callers wait', () => {
    expect(CHROMA_SEARCH_BUDGET_BOUNDS).toEqual({ min: 5_000, max: 25_000 });
    expect(MEMORY_SEARCH_CALLER_TIMEOUT_MS).toBe(30_000);
    expect(CHROMA_SEARCH_BUDGET_BOUNDS.max).toBeLessThan(MEMORY_SEARCH_CALLER_TIMEOUT_MS);
  });
});

describe('getChromaSearchBudgetMs', () => {
  let dir: string;
  let priorEnv: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'chroma-budget-'));
    priorEnv = process.env.CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS;
    delete process.env.CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS;
  });

  afterEach(() => {
    if (priorEnv === undefined) delete process.env.CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS;
    else process.env.CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS = priorEnv;
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns the value configured in the settings file', () => {
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, JSON.stringify({ CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS: '7000' }));
    expect(getChromaSearchBudgetMs(settingsPath)).toBe(7_000);
  });

  it('accepts a number a hand-edited settings file holds instead of a string', () => {
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, '{"CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS": 7000}');
    expect(getChromaSearchBudgetMs(settingsPath)).toBe(7_000);
  });

  it('uses the default and creates no settings file when none exists', () => {
    const settingsPath = join(dir, 'settings.json');
    expect(getChromaSearchBudgetMs(settingsPath)).toBe(20_000);
    expect(existsSync(settingsPath)).toBe(false);
  });
});
