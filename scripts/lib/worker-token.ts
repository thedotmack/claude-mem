import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { localApiTokenHeadersFor } from '../../src/shared/local-api-token.js';
import { USER_SETTINGS_PATH } from '../../src/shared/paths.js';
import { formatHostForUrl } from '../../src/shared/worker-url.js';

/**
 * `init` with the local API token added when `url` is a worker that may receive it. The
 * destination checked is the request's own, against the settings file these scripts read.
 */
export function withWorkerToken(url: string, init: RequestInit = {}): RequestInit {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true });
  // The token and its remote host come from the file alone, as in workerAuthHeaders.
  const file = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, false, { readOnly: true });
  const local = `http://${formatHostForUrl(settings.CLAUDE_MEM_WORKER_HOST)}:${settings.CLAUDE_MEM_WORKER_PORT}`;
  const token = localApiTokenHeadersFor({
    token: file.CLAUDE_MEM_LOCAL_API_TOKEN,
    workerOrigin: new URL(url).origin,
    // Both as origins, which leave out port 80. A malformed host or port matches nothing.
    localOrigin: URL.canParse(local) ? new URL(local).origin : local,
    configuredHost: settings.CLAUDE_MEM_WORKER_HOST,
    remoteTokenHost: file.CLAUDE_MEM_LOCAL_API_TOKEN_REMOTE_HOST,
  });
  return { ...init, headers: { ...(init.headers as Record<string, string>), ...token } };
}
