/**
 * A process launched with all three discard proxies must not take ownership
 * of the user's shared worker. Its children inherit that restriction, even
 * after the initiating hook has exited. Keep the environment intact and use
 * the normal externally-managed path for these callers.
 */
export function hasDiscardProxyEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'].every(key => {
    const value = env[key] ?? env[key.toLowerCase()];
    if (!value) return false;
    try {
      const url = new URL(value);
      return url.hostname === '127.0.0.1' && url.port === '9';
    } catch {
      return false;
    }
  });
}

/**
 * CLAUDE_MEM_WORKER_AUTOSTART=false means the worker is managed externally (a
 * process manager, a container, `worker-service.cjs --daemon`). Hooks, the MCP
 * server and `start` then use a worker that is already running but never
 * launch, kill or recycle one. Any value other than "false" keeps the default.
 *
 * A non-empty CLAUDE_MEM_WORKER_URL means the same thing, even when the value is
 * invalid: the worker lives at that URL, and a local worker sharing this data
 * directory would drain the outbox the uploader is meant to send there.
 *
 * Check the launcher environment independently of any persisted setting.
 */
export function isWorkerAutostartDisabled(settings: { CLAUDE_MEM_WORKER_AUTOSTART?: string; CLAUDE_MEM_WORKER_URL?: string },
  env: NodeJS.ProcessEnv = process.env): boolean {
  if (hasDiscardProxyEnvironment(env)) return true;
  if (settings.CLAUDE_MEM_WORKER_URL?.trim()) return true;
  return (settings.CLAUDE_MEM_WORKER_AUTOSTART ?? 'true').trim().toLowerCase() === 'false';
}
