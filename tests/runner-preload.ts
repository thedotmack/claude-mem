// A bun test invocation owns its data root, even when the shell sets one.
// Fixture subprocesses load preload.ts directly to keep their chosen root.
delete process.env.CLAUDE_MEM_DATA_DIR;
// Nor does the shell's Claude Code setup decide where tests look for Claude's
// files or whether the updater is on: run from inside Claude Code, it did.
for (const name of ['CLAUDE_CONFIG_DIR', 'DISABLE_AUTOUPDATER', 'DISABLE_UPDATES', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'FORCE_AUTOUPDATE_PLUGINS']) {
  delete process.env[name];
}
await import('./preload.ts');
