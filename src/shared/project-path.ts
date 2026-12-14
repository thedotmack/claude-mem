const ABSOLUTE_FILESYSTEM_PATH_PATTERN = /^(\/|[A-Za-z]:[\\/]|\\\\)/;

/**
 * True when `value` names an absolute filesystem path on any platform: POSIX
 * (`/...`), Windows drive (`C:\...`, `C:/...`), or UNC (`\\...`). Tested on the
 * trimmed value so caller padding cannot hide the leading separator.
 */
export function isAbsoluteFilesystemPath(value: string): boolean {
  return ABSOLUTE_FILESYSTEM_PATH_PATTERN.test(value.trim());
}
