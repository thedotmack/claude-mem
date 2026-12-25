/** The variables Bun's fetch takes a proxy for an http:// URL from. */
const HTTP_PROXY_VARIABLES = ['http_proxy', 'HTTP_PROXY', 'all_proxy', 'ALL_PROXY'];
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];

/**
 * Bun's fetch sends http://127.0.0.1 through HTTP_PROXY too, so a hook asked the proxy for the
 * worker and reported it unreachable. List the loopback names in NO_PROXY before the first request.
 * `no_proxy` wins over `NO_PROXY` when both are set, as in curl.
 */
export function bypassProxyForLoopback(env: NodeJS.ProcessEnv = process.env): void {
  if (!HTTP_PROXY_VARIABLES.some(name => env[name])) return;
  const name = env.no_proxy ? 'no_proxy' : 'NO_PROXY';
  const listed = (env[name] ?? '').split(/[\s,]+/).filter(Boolean);
  // `*` already covers every host, and curl and Python honour it only when it stands alone.
  if (listed.includes('*')) return;
  env[name] = [...new Set([...listed, ...LOOPBACK_HOSTS])].join(',');
}
