import { describe, it, expect } from 'bun:test';
import { formatTimelineForClaudeMd } from '../../src/utils/claude-md-utils.js';

describe('formatTimelineForClaudeMd title escaping', () => {
  it('escapes HTML special chars in observation titles so they cannot execute as HTML in markdown viewers', () => {
    const input = `### Dec 14, 2025

| ID | Time | T | Title | Read |
|----|------|---|-------|------|
| #123 | 11:30 PM | 🔵 | <img src=x onerror=alert(1)> | ~100 |
| #124 | 11:31 PM | 🔵 | normal title | ~50 |`;

    const result = formatTimelineForClaudeMd(input);

    // HTML tag chars must be escaped so they render as text, not as executable HTML.
    expect(result).not.toContain('<img');
    expect(result).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(result).toContain('normal title');
  });

  it('keeps titles that contain pipes intact (regex already handles them)', () => {
    const input = `### Dec 14, 2025

| ID | Time | T | Title | Read |
|----|------|---|-------|------|
| #7 | 3:00 PM | 🔵 | Parse a | b union types | ~120 |`;

    const result = formatTimelineForClaudeMd(input);
    expect(result).toContain('Parse a | b union types');
  });
});
