import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runYearReview, yearReviewScriptArgs } from '../../src/npx-cli/commands/year-review.js';

describe('npx claude-mem 2026', () => {
  test('prints usage for --help without running the renderer', () => {
    const lines: string[] = [];
    const original = console.log;
    console.log = (text: string) => { lines.push(text); };
    try {
      expect(runYearReview(['--help'])).toBe(0);
    } finally {
      console.log = original;
    }
    expect(lines.join('\n')).toContain('--no-open');
    expect(lines.join('\n')).toContain('share a card');
    expect(lines.join('\n')).not.toMatch(/private recap/i);
  });

  test('repeated --with-titles still forwards exactly one renderer flag', () => {
    expect(yearReviewScriptArgs(['--with-titles', '--with-titles'])).toEqual(['--with-titles']);
    expect(yearReviewScriptArgs(['--with-titles', '--no-open', '--with-titles'])).toEqual(['--with-titles']);
    expect(yearReviewScriptArgs(['--no-open'])).toEqual([]);
  });

  test('rejects unknown arguments and mixed menu actions', () => {
    const original = console.error;
    console.error = () => {};
    try {
      expect(runYearReview(['--menu', '--dismiss'])).toBe(2);
      expect(runYearReview(['--menu', '--no-open'])).toBe(2);
      expect(runYearReview(['--upload'])).toBe(2);
      expect(runYearReview(['--no-open', '--with-titles', 'extra'])).toBe(2);
    } finally {
      console.error = original;
    }
  });
});

test('dedicated plugin adapters use the same terminal fallback and sharing guidance', () => {
  const file = (path: string) => readFileSync(join(import.meta.dir, '../..', path), 'utf8');
  const adapter = file('claude-mem-cursor/skills/2026/SKILL.md');
  expect(adapter).toContain('npx claude-mem@latest 2026');
  expect(adapter).toContain('shared chat');
  for (const plugin of ['cowork', 'openclaw', 'claude-mem-grok-bot']) {
    expect(file(plugin + '/skills/2026/SKILL.md')).toBe(adapter);
  }
  for (const plugin of ['claude-mem-grok-bot', 'claude-mem-cursor']) {
    expect(JSON.parse(file(plugin + '/.cursor-plugin/plugin.json')).skills).toBe('./skills/');
  }
  expect(JSON.parse(file('openclaw/openclaw.plugin.json')).skills).toContain('skills/2026');
});
