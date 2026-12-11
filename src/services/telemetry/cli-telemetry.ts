/**
 * Telemetry capture for the short-lived npx CLI (install / update / uninstall).
 *
 * The worker uses the posthog-node SDK with background batching; a CLI process
 * exits seconds after the event, so instead of bundling the SDK into the npx
 * binary this posts one event directly to the public ingestion endpoint with a
 * hard 2s timeout. Same consent gate, same whitelist scrubber, same random
 * install ID as the worker transport (telemetry.ts).
 */

import { resolveTelemetryConsent, loadTelemetryConfig, getOrCreateInstallId, getOrCreateAnonymousDistinctId, installIdForEvents } from './consent.js';
import { scrubProperties } from './scrub.js';
import { getTelemetryApiKey, getTelemetryHost, buildBaseProperties, buildPersonSet } from './common.js';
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
    // The random install id rides on every event as a plain property, so the
    // onboarding funnel (install → sign-in → approval → connected → paid) can
    // be joined per install without giving profile-less events a person.
    // Read once per event and reused as the person distinct_id below, so the
    // two always match; null (left out) if telemetry.json is locked or read-only.
    const installId = installIdForEvents();
    const installIdProps = installId ? { install_id: installId } : {};
    if (!opts?.bypassVolume) {
      const decision = observeTelemetryVolume(event, properties);
      for (const closed of decision.closed) {
        posts.push(postCaptureEvent(getTelemetryApiKey(), closed.event, {
          ...closed.properties,
          ...installIdProps,
          $process_person_profile: false,
        }, signal, getOrCreateAnonymousDistinctId()));
      }
      if (!decision.forward) {
        await Promise.allSettled(posts);
        return;
      }
    }
    // Install / uninstall events build the install-keyed person profile that
    // powers retention and cohort insights. Worker and plugin events do not:
    // `$set` on the install id makes every later event for that id bill as
    // identified. See telemetry.ts.
    Object.assign(properties, installIdProps);
    if (opts?.person) {
      properties.$set = buildPersonSet(properties);
    } else {
      properties.$process_person_profile = false;
    }

    if (process.env.CLAUDE_MEM_TELEMETRY_DEBUG === '1') {
      process.stderr.write('[telemetry] ' + JSON.stringify({ event, properties }) + '\n');
    } else {
      posts.push(postCaptureEvent(
        getTelemetryApiKey(),
        event,
        properties,
        signal,
        opts?.person ? (installId ?? getOrCreateInstallId()) : getOrCreateAnonymousDistinctId(),
      ));
    }
    await Promise.allSettled(posts);
  } catch {
    // Telemetry must never break or slow the CLI. Swallow everything.
  }
}

/**
 * POST one event to the public ingestion endpoint.
 *
 * Deliberately no $geoip_disable: the raw capture API geolocates from the
 * request IP at ingest (coarse country/region/city; the IP itself is
 * discarded), matching the worker transport (telemetry.ts).
 */
async function postCaptureEvent(
  apiKey: string,
  event: string,
  properties: Record<string, unknown>,
  signal: AbortSignal,
  distinctId: string,
): Promise<void> {
  await fetch(`${getTelemetryHost()}/capture/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      event,
      distinct_id: distinctId,
      properties,
    }),
    signal,
  });
}
