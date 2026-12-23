/**
 * Limit for one synchronous git lookup of a repository root or remote. git
 * answers these in milliseconds; 5 s bounds a hung git, the same limit and
 * reason as GIT_TIMEOUT_MS in src/cli/deliverables-capture.ts. It must not be
 * much shorter: antivirus can hold a single file open for up to 2 s, and a git
 * that is only slow must still answer, because the caller otherwise files the
 * session under the folder name instead of the repository.
 */
export const GIT_PROBE_TIMEOUT_MS = 5_000;
