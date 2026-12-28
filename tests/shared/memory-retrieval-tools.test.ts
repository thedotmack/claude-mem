import { describe, expect, it, spyOn } from 'bun:test';
import { isRecursiveMemoryTool, isExplicitMemoryWrite } from '../../src/shared/memory-retrieval-tools.js';
import { logger } from '../../src/utils/logger.js';
import { observationHandler } from '../../src/cli/handlers/observation.js';

describe('claude-mem retrieval and explicit note classifiers', () => {
  it('excludes normalized MCP retrieval names and native mem_search', () => {
    for (const name of ['claude_mem_search', 'claude_mem_timeline', 'claude_mem_get_observations', 'dumb_search', 'mcp__mcp_search__dumb_search', 'mem_search', 'get_summaries', 'mcp__mcp_search__mem_search', 'mcp__mcp-search__get_observations', 'mcp__plugin_claude-mem_mcp-search__mem_search', 'mcp__claude_mem_remote__get_summaries']) {
      expect(isRecursiveMemoryTool(name)).toBe(true);
      expect(isExplicitMemoryWrite(name)).toBe(false);
    }
  });
  it('keeps unrelated search tools and explicit writes out of the retrieval gate', () => {
    for (const name of ['search', 'mcp__notion__search', 'mcp__other__mem_search', 'save_memory', 'mcp__mcp_search__save_memory']) expect(isRecursiveMemoryTool(name)).toBe(false);
    for (const name of ['save_memory', 'mcp__mcp_search__save_memory']) expect(isExplicitMemoryWrite(name)).toBe(true);
    expect(isExplicitMemoryWrite('mcp__other__save_memory')).toBe(false);
  });
  it('does not feed archive reads and explicit interpretations back into the observer', () => {
    for (const prefix of ['', 'mcp__plugin_claude-mem_mcp-search__']) {
      expect(isRecursiveMemoryTool(prefix + 'get_transcript_segment')).toBe(true);
      expect(isRecursiveMemoryTool(prefix + 'save_meta_observation')).toBe(true);
      expect(isRecursiveMemoryTool(prefix + 'reobserve_transcript')).toBe(true);
    }
    expect(isRecursiveMemoryTool('mcp__other__get_transcript_segment')).toBe(false);
    expect(isRecursiveMemoryTool('mcp__other__save_meta_observation')).toBe(false);
    expect(isRecursiveMemoryTool('mcp__other__reobserve_transcript')).toBe(false);
  });
  it('keeps private review cards out of the observer on native and Claude-Mem tool transports', () => {
    for (const name of ['get_review_stack', 'import_review_cards', 'mcp__mcp-search__get_review_stack', 'mcp__cmem__import_review_cards']) {
      expect(isRecursiveMemoryTool(name)).toBe(true);
    }
    expect(isRecursiveMemoryTool('mcp__unrelated__import_review_cards')).toBe(false);
  });
  it('drops retrieval hooks before any spool, runtime request or input logging', async () => {
    const dataIn = spyOn(logger, 'dataIn').mockImplementation(() => {});
    try {
      const result = await observationHandler.execute({ sessionId: 'memory-read-fixture', cwd: '', toolName: 'mcp__mcp_search__mem_search', toolInput: { continuation: 'signed-memory-index' } });
      expect(result).toMatchObject({ continue: true, suppressOutput: true, exitCode: 0 });
      expect(dataIn).not.toHaveBeenCalled();
    } finally {
      dataIn.mockRestore();
    }
  });
});
