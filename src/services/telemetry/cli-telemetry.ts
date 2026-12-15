/**
 * Telemetry capture for the short-lived npx CLI (install / update / uninstall).
 *
 * The worker batches in the background (tinybird.ts); a CLI process exits
 * seconds after the event, so this posts directly to the Tinybird Events API
 * with a hard 2s timeout. Same consent gate, same whitelist scrubber, same
 * anonymous install ID as the worker transport (telemetry.ts). No token
 * configured => silent no-op.
 */

import { resolveTelemetryConsent, loadTelemetryConfig, getOrCreateInstallId, getOrCreateAnonymousDistinctId } from './consent.js';
import { scrubProperties } from './scrub.js';
import { getTinybirdToken, getTinybirdHost, getTinybirdDatasource, buildBaseProperties, buildPersonSet } from './common.js';
import { observeTelemetryVolume } from './daily-volume.js';

const CAPTURE_TIMEOUT_MS = 2000;

/**
 * Capture a single CLI event. Resolves when the event is sent, times out, or
 * is skipped (no consent / no key). Never throws, never rejects — an install
 * must finish identically with telemetry unreachable.
 */
export async function captureCliEvent(
  event: string,
  props?: Record<string, unknown>,
  opts?: { person?: boolean; bypassVolume?: boolean }
): Promise<void> {
  try {
    if (!resolveTelemetryConsent(process.env, loadTelemetryConfig())) {
      return;
    }

    const properties: Record<string, unknown> = scrubProperties({
      ...buildBaseProperties(),
      ...(props ?? {}),
    });
    // One timeout for every post this call makes, sent in parallel, so the
    // first capture of a day (which also closes yesterday's rollups, one per
    // feature and tool) still finishes within CAPTURE_TIMEOUT_MS.
    const signal = AbortSignal.timeout(CAPTURE_TIMEOUT_MS);
    const posts: Promise<void>[] = [];
    if (!opts?.bypassVolume) {
      const decision = observeTelemetryVolume(event, properties);
      for (const closed of decision.closed) {
        posts.push(postCaptureEvent(closed.event, {
          ...closed.properties,
          $process_person_profile: false,
        }, signal, getOrCreateAnonymousDistinctId()));
      }
      if (!decision.forward) {
        await Promise.allSettled(posts);
        return;
      }
    }
    // Install / uninstall events carry $set person properties on the install
    // id (preserved in-row for query-side retention/cohort slicing; Tinybird
    // has no person profiles). Worker and plugin events do not. See
    // telemetry.ts.
    if (opts?.person) {
      properties.$set = buildPersonSet(properties);
    } else {
      properties.$process_person_profile = false;
    }

    if (process.env.CLAUDE_MEM_TELEMETRY_DEBUG === '1') {
      process.stderr.write('[telemetry] ' + JSON.stringify({ event, properties }) + '\n');
    } else {
      posts.push(postCaptureEvent(
        event,
        properties,
        signal,
        opts?.person ? getOrCreateInstallId() : getOrCreateAnonymousDistinctId(),
      ));
    }
    await Promise.allSettled(posts);
  } catch {
    // Telemetry must never break or slow the CLI. Swallow everything.
  }
}

/**
 * POST one event row to the Tinybird Events API (NDJSON, one line).
 * Tinybird derives no GeoIP location at ingest; none is collected here.
 */
async function postCaptureEvent(
  event: string,
  properties: Record<string, unknown>,
  signal: AbortSignal,
  distinctId: string,
): Promise<void> {
  const token = getTinybirdToken();
  if (!token) return;
  await fetch(`${getTinybirdHost()}/v0/events?name=${encodeURIComponent(getTinybirdDatasource())}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/x-ndjson',
    },
    body: JSON.stringify({
      event,
      distinct_id: distinctId,
      timestamp: new Date().toISOString(),
      properties: JSON.stringify(properties),
    }),
    signal,
  });
}
