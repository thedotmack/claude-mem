// SPDX-License-Identifier: Apache-2.0
import { homedir } from 'node:os';
import { ensureWorkerRunning, getWorkerPort, workerHttpRequest } from '../shared/worker-utils.js';
import { openCleanUrl } from './cloud-sync-panel.js';

interface Steps {
  ready?: () => Promise<boolean>;
  request?: typeof workerHttpRequest;
  open?: (url: string) => void;
  port?: () => number;
}

/**
 * "Open mine" on the Personal AI invitation: what `npx claude-mem me` does,
 * without npx. The worker makes the folder and turns on password hiding, then
 * the page opens. The address carries no token: the page has no data in it.
 * False when the folder couldn't be made, so the panel can offer something else.
 */
export async function openPersonalAi(steps: Steps = {}): Promise<boolean> {
  const { ready = ensureWorkerRunning, request = workerHttpRequest, port = getWorkerPort,
    open = (url: string) => openCleanUrl(url, process.platform, homedir(), process.env) } = steps;
  try {
    if (!await ready()) return false;
    const made = await request('/api/me/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-personal-ai': '1' }, body: '{}',
    });
    if (!made.ok) return false;
    if (process.env.CMEM_REVIEW_NO_OPEN !== '1') open(`http://localhost:${port()}/me`);
    return true;
  } catch { return false; }
}
