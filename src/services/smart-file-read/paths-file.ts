/**
 * tree-sitter's `--paths` option reads one path per line and has no escape
 * syntax (https://tree-sitter.github.io/tree-sitter/cli/query.html#--paths-paths_file).
 * A POSIX filename may contain a newline, so such a path would arrive as two
 * entries and the parser would read a file the batch never selected. Those names
 * are dropped rather than escaped: there is nothing to escape them with, and a
 * dropped file only loses its own symbols. Windows cannot create such a name.
 */
export function pathsFileSafeFiles(sourceFiles: readonly string[]): string[] {
  return sourceFiles.filter(file => !file.includes('\n') && !file.includes('\r'));
}

/** The manifest body for `--paths`, or null when no file in the batch is safe to list. */
export function pathsFileContents(sourceFiles: readonly string[]): string | null {
  const safe = pathsFileSafeFiles(sourceFiles);
  return safe.length === 0 ? null : safe.join('\n') + '\n';
}
