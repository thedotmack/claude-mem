// Optional live interaction counts. This short-lived loopback receiver serves
// no files, never gets the HTML and cannot launch, navigate or share anything.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { unlinkSync } from 'node:fs';
import { captureCliEvent } from '../services/telemetry/cli-telemetry.js';
import { explainTelemetryConsent, loadTelemetryConfig } from '../services/telemetry/consent.js';
import { resolveDataDir } from '../shared/data-dir.js';
import { wrappedTelemetryPermitted } from './wrapped-panel.js';

const interactions = new Set([
  'recap_opened', 'film_finished', 'cards_seen', 'picker_opened', 'download_clicked',
  'share_completed', 'image_copied', 'support_x', 'cloud_clicked',
  'cloud_cta_seen', 'trial_offer_seen', 'trial_offer_clicked', 'x_draft_clicked',
]);

function allowed() {
  if (!wrappedTelemetryPermitted() || process.env.SSH_TTY || process.env.SSH_CONNECTION) return false;
  // Existing telemetry defaults alone do not opt someone into live browser reporting.
  const consent = explainTelemetryConsent(process.env, loadTelemetryConfig());
  return consent.enabled && consent.source !== 'default';
}

export function wrappedRunProperties(trigger: string, layout?: string) {
  return trigger === 'popup' && (layout === 'single' || layout === 'dual')
    ? { trigger, wrapped_layout: layout } : { trigger };
}

export async function liveActions(trigger: string, lifetime = 180000, layout?: string) {
  if (!allowed() || !['skill', 'cli', 'popup', 'menu'].includes(trigger)) return;
  const expires = Date.now() + Math.min(lifetime, 180000);
  const nonce = randomUUID();
  const seen = new Set<string>();
  const server = createServer({ maxHeaderSize: 4096 }, (req, res) => {
    const outcome = req.url?.split('/')[2] ?? '';
    if (req.method !== 'POST' || req.headers.host !== host || req.headers.origin !== 'null' ||
        req.url !== '/' + nonce + '/' + outcome || !interactions.has(outcome) ||
        req.headers['transfer-encoding'] || req.headers['content-length'] !== '0') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(204, { 'Access-Control-Allow-Origin': 'null', 'Cache-Control': 'no-store', Connection: 'close' }).end();
    if (Date.now() >= expires || req.headers.dnt === '1' || !allowed() || seen.has(outcome)) return;
    seen.add(outcome);
    void captureCliEvent('wrapped_2026_action', { ...wrappedRunProperties(trigger, layout), outcome }, { bypassVolume: true });
  });
  let host = '';
  server.requestTimeout = server.headersTimeout = 3000;
  server.setTimeout(3000);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') { server.close(); return; }
  host = '127.0.0.1:' + address.port;
  const temporary = join(resolveDataDir(), 'year-in-review', '.live-' + nonce + '.html');
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    process.off('SIGINT', close);
    process.off('SIGTERM', close);
    process.off('exit', close);
    clearTimeout(timer);
    server.close();
    server.closeAllConnections?.();
    try { unlinkSync(temporary); } catch { /* The launcher used its offline fallback. */ }
  }
  const timer = setTimeout(close, expires - Date.now());
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  process.once('exit', close);
  return { endpoint: 'http://' + host + '/' + nonce, close };
}
