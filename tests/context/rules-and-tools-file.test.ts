// The SessionStart message opens with one line pointing at the Rules + Tools
// file instead of repeating how to read the timeline and use the tools.
import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync, rmSync, statSync } from 'fs';
import { homedir } from 'os';
import { renderHeader } from '../../src/services/context/sections/HeaderRenderer.js';
import {
  rulesAndToolsDisplayPath,
  rulesAndToolsFilePath,
  rulesAndToolsPointerLine,
} from '../../src/services/context/RulesAndToolsFile.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { WORK_STATE_RULE } from '../../src/shared/memory-instructions.js';

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

afterEach(() => {
  rmSync(rulesAndToolsFilePath(), { force: true });
});

describe('Rules + Tools file', () => {
  it('is the whole header: one line, then a blank line', () => {
    expect(renderHeader({}, false)).toEqual([rulesAndToolsPointerLine(), '']);
    expect(rulesAndToolsPointerLine()).toBe(`Access Claude-Mem Rules + Tools: ${rulesAndToolsDisplayPath()}`);
    expect(rulesAndToolsDisplayPath(`${homedir()}/.claude-mem/RULES-AND-TOOLS.md`)).toBe('~/.claude-mem/RULES-AND-TOOLS.md');
  });

  it("keeps describing the global mode while a render uses a project's mode, which gets its own legend line", () => {
    const modes = ModeManager.getInstance();
    modes.loadMode('code');
    const global = modes.getActiveMode();
    const gstack = modes.resolveMode('code--gstack');
    try {
      modes.useModeSnapshot(gstack, global);
      const header = renderHeader({}, false);
      expect(header[0]).toBe(rulesAndToolsPointerLine());
      expect(header[1]).toStartWith(`This project's mode: ${gstack.name} (code--gstack). Legend: 🎯session `);
      expect(header[1]).toContain('shipped');
      const text = readFileSync(rulesAndToolsFilePath(), 'utf-8');
      expect(text).toContain('Search Claude-Mem first');
      expect(text).toContain('Mode: ');
      expect(text).toContain('(code)');
      // A render in the global mode itself adds no line and leaves the file as it is,
      // as do briefings and previews that never name a mode.
      modes.useModeSnapshot(global);
      expect(renderHeader({}, false)).toEqual([rulesAndToolsPointerLine(), '']);
      expect(readFileSync(rulesAndToolsFilePath(), 'utf-8')).toBe(text);
    } finally {
      modes.loadMode('code');
    }
  });

  it('uses the project language for the pointer and legend, and the global language for the shared file', () => {
    const modes = ModeManager.getInstance();
    const global = modes.loadMode('code');
    try {
      expect(modes.languageForMode('code--chill--zh')).toBe('zh');
      expect(modes.languageForMode('missing-mode')).toBeUndefined();
      expect(modes.getActiveMode()).toBe(global);
      const chinese = modes.resolveMode('code--zh');
      modes.useModeSnapshot(chinese, global);
      const header = renderHeader({}, false);
      expect(header[0]).toBe(`查看 Claude-Mem 规则与工具： ${rulesAndToolsDisplayPath()}`);
      expect(header[1]).toContain('(code--zh)。图例：🎯session');
      expect(readFileSync(rulesAndToolsFilePath(), 'utf-8')).toStartWith('# Claude-Mem Rules + Tools\n');

      modes.useModeSnapshot(global, chinese);
      expect(renderHeader({ fetchByIdSupported: false }, false)[0]).toBe(rulesAndToolsPointerLine());
      const file = readFileSync(rulesAndToolsFilePath(), 'utf-8');
      expect(file).toStartWith('# Claude-Mem 规则与工具\n');
      expect(file).toContain('查看详情：使用 observation_search');
      expect(file).toContain('Server 运行时：');
      expect(file).not.toContain('Worker 运行时：');
    } finally {
      modes.loadMode('code');
    }
  });

  it('describes the global mode with the GStack types, whichever render wrote it', () => {
    const modes = ModeManager.getInstance();
    modes.loadMode('code');
    renderHeader({}, false);
    const text = readFileSync(rulesAndToolsFilePath(), 'utf-8');
    expect(text).toContain('shipped');
    expect(text).toContain('(code)');
  });

  it('writes the file the line points to: how to read the timeline, then the rules and tools', () => {
    renderHeader({}, false);
    const text = readFileSync(rulesAndToolsFilePath(), 'utf-8');
    expect(text).toStartWith('# Claude-Mem Rules + Tools\n');
    expect(text).toContain('Format: ID TIME TYPE TITLE');
    expect(text).toContain('Legend: 🎯session ');
    expect(text).toContain('Mode: ');
    expect(text).toContain('Fetch details: get_observations([IDs]) | Search: mem-search skill');
    expect(text).toContain(WORK_STATE_RULE);
    expect(text).toContain('# claude-mem memory use');
  });

  it('names the server tools for server runtime, which has no by-id fetch', () => {
    renderHeader({ fetchByIdSupported: false }, false);
    const text = readFileSync(rulesAndToolsFilePath(), 'utf-8');
    expect(text).toContain('Fetch details: observation_search by title');
    expect(text).not.toContain('get_observations([IDs])');
  });

  it('rewrites the file only when its text changes', () => {
    renderHeader({}, false);
    const firstWrite = statSync(rulesAndToolsFilePath()).mtimeMs;
    const firstText = readFileSync(rulesAndToolsFilePath(), 'utf-8');
    Bun.sleepSync(20);
    renderHeader({}, false);
    expect(statSync(rulesAndToolsFilePath()).mtimeMs).toBe(firstWrite);
    renderHeader({ fetchByIdSupported: false }, false);
    expect(readFileSync(rulesAndToolsFilePath(), 'utf-8')).not.toBe(firstText);
  });
});
