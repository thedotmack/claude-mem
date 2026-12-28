import { describe, expect, it } from 'bun:test';
import { GSTACK_MODE_ID, isGstackCommand, isGstackModeId } from '../../src/shared/gstack-detection.js';

describe('GStack detection', () => {
  it('switches to the code--gstack mode', () => {
    expect(GSTACK_MODE_ID).toBe('code--gstack');
  });

  it('sees the commands every GStack skill runs first', () => {
    expect(isGstackCommand('Bash', { command: '~/.claude/skills/gstack/bin/gstack-update-check 2>/dev/null || true' })).toBe(true);
    expect(isGstackCommand('Bash', { command: '_PROACTIVE=$(~/.claude/skills/gstack/bin/gstack-config get proactive)' })).toBe(true);
  });

  it('ignores ordinary shell commands and other tools', () => {
    expect(isGstackCommand('Bash', { command: 'npm test' })).toBe(false);
    expect(isGstackCommand('Read', { file_path: '/repo/gstack-config.md' })).toBe(false);
    expect(isGstackCommand('Bash', {})).toBe(false);
    expect(isGstackCommand('Bash', null)).toBe(false);
  });
});

describe('GStack detection only counts commands, not mentions', () => {
  for (const command of [
    'grep -rn gstack-config src',
    'cat docs/gstack-config.md',
    'echo "run gstack-update-check later"',
    'git commit -m "fix gstack-config parsing"',
    'ls ~/.claude/skills/gstack/bin/gstack-config.bak',
    'echo "example; gstack-config get proactive"',
    "echo 'a && gstack-update-check'",
    'cat > notes.md <<EOF\nRun this first:\ngstack-config get proactive\nEOF',
    "cat <<'DOC' > x.md\n~/.claude/skills/gstack/bin/gstack-update-check\nDOC",
    'ls # then gstack-config get proactive',
  ]) {
    it(`ignores: ${command}`, () => {
      expect(isGstackCommand('Bash', { command })).toBe(false);
    });
  }

  for (const command of [
    'gstack-config get proactive',
    'cd /repo && ~/.claude/skills/gstack/bin/gstack-update-check',
    '_UPD=$(~/.claude/skills/gstack/bin/gstack-update-check 2>/dev/null || .claude/skills/gstack/bin/gstack-update-check 2>/dev/null || true)',
    'echo start\n~/.claude/skills/gstack/bin/gstack-config get telemetry',
    'echo "update: $(~/.claude/skills/gstack/bin/gstack-update-check 2>/dev/null)"',
    'cat <<EOF > x.md\nexample\nEOF\ngstack-config get proactive',
  ]) {
    it(`sees: ${command.slice(0, 60)}`, () => {
      expect(isGstackCommand('Bash', { command })).toBe(true);
    });
  }
});

describe('isGstackModeId', () => {
  it('knows which modes already record GStack', () => {
    for (const id of ['gstack', 'gstack--chill', 'code--gstack', 'code--gstack--chill']) expect(isGstackModeId(id)).toBe(true);
    for (const id of ['code', 'code--chill', 'law-study', 'my-gstack-notes', undefined, '']) expect(isGstackModeId(id)).toBe(false);
  });
});
