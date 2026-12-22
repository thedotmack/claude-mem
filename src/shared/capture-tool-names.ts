/**
 * Shared canonical tool-name mapping for native harness captures.
 *
 * OpenCode, Pi, and DeepSeek Harness expose lowercase built-in names (`read`,
 * `write`, `edit`, `bash`), whereas worker file-evidence extraction and
 * `CLAUDE_MEM_SKIP_BASH_PATTERNS` match the capitalized vocabulary.
 */

export const CAPTURE_TOOL_NAMES: ReadonlyMap<string, string> = new Map([
  ["read", "Read"],
  ["write", "Write"],
  ["edit", "Edit"],
  ["bash", "Bash"],
]);

export function canonicalCaptureToolName(name: string): string {
  return CAPTURE_TOOL_NAMES.get(name) ?? name;
}
