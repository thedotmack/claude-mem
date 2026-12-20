const FILE_TOOLS = new Set(['Edit', 'Write', 'Read', 'NotebookEdit']);

/** A file operation on Claude's own session-memory notes. Observing it would record memory about memory. */
export function isSessionMemoryFileCall(toolName: string, toolInput: unknown, platformSource?: string): boolean {
  if (!FILE_TOOLS.has(toolName) || !toolInput || typeof toolInput !== 'object') return false;
  const input = toolInput as { file_path?: string; notebook_path?: string; path?: unknown };
  const filePath = input.file_path || input.notebook_path
    || (platformSource === 'hermes' && typeof input.path === 'string' ? input.path : '');
  return !!filePath && filePath.includes('session-memory')
    && (typeof filePath !== 'string' || /(?:^|[/\\])session-memory[/\\]/.test(filePath));
}
