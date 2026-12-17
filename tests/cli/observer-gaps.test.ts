// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { runObserverCommand } from '../../src/cli/observer-gaps.js';
import { LIVE_OBSERVER_MAX_AGE_MS } from '../../src/shared/observer-work-policy.js';

function createDbWithGap(dbPath: string): void {
  const store = new SessionStore(dbPath);
  try {
    const sessionDbId = store.createSDKSession('sess-gap', 'proj', 'prompt-1', undefined, 'claude-code');
    store.saveUserPrompt('sess-gap', 1, 'prompt-1', sessionDbId);
    const expiredMs = Date.now() - LIVE_OBSERVER_MAX_AGE_MS - 60_000;
    store.db.prepare(
      `INSERT INTO tool_uses (tool_use_id, content_session_id, session_db_id, project, platform_source, tool_name, tool_input, tool_response, prompt_number, created_at, created_at_epoch) VALUES ('tu-gap-1', 'sess-gap', ?, 'proj', 'claude-code', 'Read', '{"f":"x"}', '{"r":"y"}', 1, '2026-12-05T00:00:00Z', ?)`,
    ).run(sessionDbId, expiredMs);
  } finally {
    store.close();
  }
}

async function captureGapsText(settings: Record<string, unknown>): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'cm-obs-gaps-tip-'));
  const dbPath = join(dir, 'test.db');
  const settingsPath = join(dir, 'settings.json');
  try {
    writeFileSync(settingsPath, JSON.stringify(settings));
    createDbWithGap(dbPath);
    const chunks: string[] = [];
    const spy = spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    });
    try {
      const exitCode = await runObserverCommand('gaps', [], { dbPath, settingsPath });
      expect(exitCode).toBe(0);
    } finally {
      spy.mockRestore();
    }
    return chunks.join('');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('observer gaps batching tip', () => {
  it('emits CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE tip when openrouter batch size is 1', async () => {
    const output = await captureGapsText({
      CLAUDE_MEM_PROVIDER: 'openrouter',
      CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE: '1',
    });
    expect(output).toContain('CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE');
  });

  it('emits CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE tip when openai-compatible batch size is 1', async () => {
    const output = await captureGapsText({
      CLAUDE_MEM_PROVIDER: 'openai-compatible',
      CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE: '1',
    });
    expect(output).toContain('CLAUDE_MEM_OPENAI_COMPAT_OBSERVATION_BATCH_SIZE');
  });

  it('omits the batching tip when batch size is raised or provider does not use one', async () => {
    const raised = await captureGapsText({
      CLAUDE_MEM_PROVIDER: 'openrouter',
      CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE: '4',
    });
    expect(raised).not.toContain('OBSERVATION_BATCH_SIZE');

    const otherProvider = await captureGapsText({
      CLAUDE_MEM_PROVIDER: 'claude',
      CLAUDE_MEM_OPENROUTER_OBSERVATION_BATCH_SIZE: '1',
    });
    expect(otherProvider).not.toContain('OBSERVATION_BATCH_SIZE');
  });
});
