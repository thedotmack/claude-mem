// A bun test invocation owns its data root, even when the shell sets one.
// Fixture subprocesses load preload.ts directly to keep their chosen root.
delete process.env.CLAUDE_MEM_DATA_DIR;
await import('./preload.ts');
