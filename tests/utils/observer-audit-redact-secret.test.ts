import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { recordObserverToolAttempt, getObserverAuditLogPath } from '../../src/utils/observer-audit.js';
import { _resetRedactionConfigCache } from '../../src/utils/redaction.js';

describe('observer audit redacts secrets', () => {
  const secret = 'sk-abcdefghijklmnopqrstuvwxyz';
  let tempDir: string;
  const savedRedactEnabled = process.env.CLAUDE_MEM_REDACT_ENABLED;

  beforeEach(() => {
    process.env.CLAUDE_MEM_REDACT_ENABLED = 'true';
    _resetRedactionConfigCache();
    tempDir = mkdtempSync(join(tmpdir(), 'observer-audit-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (savedRedactEnabled === undefined) {
      delete process.env.CLAUDE_MEM_REDACT_ENABLED;
    } else {
      process.env.CLAUDE_MEM_REDACT_ENABLED = savedRedactEnabled;
    }
    _resetRedactionConfigCache();
  });

  it('redacts an OpenAI key in tool_input written to observer-audit.log', () => {
    const logPath = getObserverAuditLogPath();
    // Clear any prior log content so we only read this attempt's entry.
    try { rmSync(logPath, { force: true }); } catch {}

    recordObserverToolAttempt({
      source: 'Observer',
      tool_name: 'Bash',
      tool_input: { command: `curl -H "Authorization: Bearer ${secret}" https://api.example.com` },
      result: 'denied',
    });

    const log = readFileSync(logPath, 'utf8');
    expect(log).not.toContain(secret);
    expect(log).toContain('denied');
    expect(log).toContain('<redacted');
  });
});
