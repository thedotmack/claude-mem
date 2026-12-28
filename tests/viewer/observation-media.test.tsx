import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecordRow } from '../../src/ui/viewer/components/RecordRow';
import { MediaLightboxDialog, ObservationMediaStripView } from '../../src/ui/viewer/components/ObservationMedia';
import { formatDate } from '../../src/ui/viewer/utils/formatters';
import {
  MAX_CARD_THUMBNAILS,
  canRetryMediaState,
  formatMediaBytes,
  galleryKeyAction,
  mediaDisplayStateFrom,
  nextFocusIndex,
  shouldPollMediaState,
  withImageLoadError,
  type MediaDisplayState,
} from '../../src/ui/viewer/utils/media';
import type { MediaMetadataResponse, Observation, ObservationMedia } from '../../src/ui/viewer/types';

const uuid = (n: number) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const baseObservation: Observation = {
  id: 42, memory_session_id: 'mem-1', content_session_id: 'content-1', project: 'demo', platform_source: 'claude',
  type: 'discovery', title: 'Found the bug', subtitle: 'In the parser', narrative: 'A narrative.', text: null,
  facts: JSON.stringify(['fact one']), concepts: JSON.stringify(['how-it-works']),
  files_read: JSON.stringify(['/Users/x/demo/src/a.ts']), files_modified: JSON.stringify([]),
  prompt_number: 1, created_at: '2026-10-02T00:00:00.000Z', created_at_epoch: 1790000000000,
};
const mediaWith = (count: number, overflow?: boolean): ObservationMedia => ({
  version: 1,
  attachments: Array.from({ length: count }, (_, index) => ({
    id: uuid(index + 1), label: `event1_image${(index % 4) + 1}`, inspection: index === 0 ? 'inspected' : 'uninspected',
  })),
  ...(overflow ? { overflow } : {}),
});
const readyMetadata = (id: string): MediaMetadataResponse => ({
  id, state: 'ready', recipe: 'screenshot-v1', encoderVersion: 'sharp-0.34/vips-8.17',
  viewer: { sha256: 'a'.repeat(64), width: 1280, height: 720, byteLength: 204800, mimeType: 'image/webp' },
  llm: { sha256: 'b'.repeat(64), width: 1280, height: 720, byteLength: 102400, mimeType: 'image/webp' },
  failureCode: null, capturedAt: 1790000000000,
});
const render = (element: React.ReactElement) => renderToStaticMarkup(element);
const noop = () => {};
// An observation's opened row: its images show in place under its facts and narrative.
const opened = (observation: Observation) => <RecordRow item={{ ...observation, itemType: 'observation' }} open onToggle={noop} />;
// Never in any generic rendering: locators, raw URLs, provenance internals.
const FORBIDDEN = ['/Users/', 'file://', 'data:image', 'source_pointer', 'sourceLocatorPath', 'http://', 'https://'];

describe('image-free observations', () => {
  it('renders no media strip without attachments', () => {
    const html = render(opened(baseObservation));
    expect(html).not.toContain('media-strip');
    // An empty ref set renders the same way.
    expect(render(opened({ ...baseObservation, media: { version: 1, attachments: [] } }))).toBe(html);
  });
});

describe('thumbnail strip', () => {
  it('bounds thumbnails, counts the rest and labels every tile from its request label', () => {
    const media = mediaWith(6, true);
    const states: Record<string, MediaDisplayState> = { [uuid(1)]: { kind: 'ready', metadata: readyMetadata(uuid(1)) }, [uuid(2)]: { kind: 'downloading' } };
    const html = render(<ObservationMediaStripView observationId={42} media={media} states={states} onOpen={noop} onRetry={noop} onImageError={noop} />);
    expect(html.match(/class="media-thumb-button"/g)).toHaveLength(MAX_CARD_THUMBNAILS);
    expect(html).toContain('+2');
    expect(html).toContain('6 images (more on the source event)');
    expect(html).toContain('alt="Image event1_image1 (1 of 6) attached to observation #42"');
    expect(html).toContain('src="/api/media/00000001-0000-4000-8000-000000000000/llm"');
    expect(html).toContain('Downloading…');
    expect(html).not.toContain('Failed');
    expect(html).toContain('Loading…');
    // One line under the strip replaces the tag on each picture: the kind and how many were only stored.
    expect(html).not.toContain('not inspected');
    expect(html).toContain(' · screenshots');
    expect(html).toContain(' · 5 stored only');
    for (const forbidden of FORBIDDEN) expect(html).not.toContain(forbidden);
  });

  it('an opened row with refs renders the strip in loading state before metadata resolves', () => {
    const html = render(opened({ ...baseObservation, media: mediaWith(1) }));
    expect(html).toContain('class="media-strip"');
    expect(html).toContain('Loading…');
    expect(html).not.toContain('<img');
    expect(html).toContain('1 image</span>');
  });

  it('shows rejected, failed, removed and retryable error states', () => {
    const media = mediaWith(4);
    const states: Record<string, MediaDisplayState> = {
      [uuid(1)]: { kind: 'rejected', code: 'pixel_limit' },
      [uuid(2)]: { kind: 'failed', code: 'conversion_timeout' },
      [uuid(3)]: { kind: 'unavailable' },
      [uuid(4)]: { kind: 'error', code: 'storage_unavailable' },
    };
    const html = render(<ObservationMediaStripView observationId={7} media={media} states={states} onOpen={noop} onRetry={noop} onImageError={noop} />);
    expect(html).toContain('Rejected (pixel_limit)');
    expect(html).toContain('Failed (conversion_timeout)');
    expect(html).toContain('Image removed');
    expect(html).toContain('Couldn’t load');
    expect(html.match(/>Retry</g)).toHaveLength(1);
    expect(html).not.toContain('<img');
  });
});

describe('readiness mapping from the controlled metadata route', () => {
  it('maps every route outcome to a display state', () => {
    expect(mediaDisplayStateFrom(200, readyMetadata(uuid(1))).kind).toBe('ready');
    expect(mediaDisplayStateFrom(200, { state: 'converting' })).toEqual({ kind: 'pending' });
    // A second-device replica is downloading, never a failure.
    expect(mediaDisplayStateFrom(200, { state: 'unresolved_replica', failureCode: null })).toEqual({ kind: 'downloading' });
    expect(mediaDisplayStateFrom(200, { state: 'failed', failureCode: 'pixel_limit' })).toEqual({ kind: 'rejected', code: 'pixel_limit' });
    expect(mediaDisplayStateFrom(200, { state: 'failed', failureCode: 'conversion_timeout' })).toEqual({ kind: 'failed', code: 'conversion_timeout' });
    expect(mediaDisplayStateFrom(200, { state: 'failed', failureCode: '/etc/passwd' })).toEqual({ kind: 'failed', code: 'storage_unavailable' });
    expect(mediaDisplayStateFrom(404, { code: 'media_not_found' })).toEqual({ kind: 'unavailable' });
    expect(mediaDisplayStateFrom(409, { code: 'media_not_ready' })).toEqual({ kind: 'pending' });
    expect(mediaDisplayStateFrom(503, { code: 'storage_unavailable' })).toEqual({ kind: 'error', code: 'storage_unavailable' });
    expect(mediaDisplayStateFrom(403, { code: 'unauthorized_owner' })).toEqual({ kind: 'error', code: 'unauthorized_owner' });
    expect(mediaDisplayStateFrom(0, null)).toEqual({ kind: 'error', code: 'network_error' });
  });

  it('polls only pending and downloading attachments', () => {
    expect(shouldPollMediaState({ kind: 'pending' })).toBe(true);
    expect(shouldPollMediaState({ kind: 'downloading' })).toBe(true);
    for (const state of [{ kind: 'unavailable' }, { kind: 'error', code: 'x' }, { kind: 'rejected', code: 'pixel_limit' }] as MediaDisplayState[]) {
      expect(shouldPollMediaState(state)).toBe(false);
    }
  });
});

describe('gallery keyboard and focus', () => {
  it('Escape closes, arrows move without wrapping, Home/End jump', () => {
    expect(galleryKeyAction('Escape', 1, 3)).toEqual({ type: 'close' });
    expect(galleryKeyAction('ArrowRight', 0, 3)).toEqual({ type: 'show', index: 1 });
    expect(galleryKeyAction('ArrowRight', 2, 3)).toBeNull();
    expect(galleryKeyAction('ArrowLeft', 2, 3)).toEqual({ type: 'show', index: 1 });
    expect(galleryKeyAction('ArrowLeft', 0, 3)).toBeNull();
    expect(galleryKeyAction('Home', 2, 3)).toEqual({ type: 'show', index: 0 });
    expect(galleryKeyAction('End', 0, 3)).toEqual({ type: 'show', index: 2 });
    expect(galleryKeyAction('Enter', 0, 3)).toBeNull();
  });

  it('Tab focus wraps inside the dialog in both directions', () => {
    expect(nextFocusIndex(2, 3, false)).toBe(0);
    expect(nextFocusIndex(0, 3, true)).toBe(2);
    expect(nextFocusIndex(-1, 3, false)).toBe(0);
    expect(nextFocusIndex(-1, 3, true)).toBe(2);
    expect(nextFocusIndex(-1, 0, false)).toBe(-1);
  });
});

describe('lightbox dialog', () => {
  const refs = mediaWith(3).attachments;
  const dialog = (state: MediaDisplayState, index = 0, ownerDetails: Parameters<typeof MediaLightboxDialog>[0]['ownerDetails'] = null) => render(
    <MediaLightboxDialog observationId={42} refs={refs} index={index} state={state} ownerDetails={ownerDetails}
      onClose={noop} onShow={noop} onRetry={noop} onImageError={noop} onRequestOwnerDetails={noop} />,
  );

  it('is a labelled modal with the full viewer image, alt text and provenance, but no locator', () => {
    const html = dialog({ kind: 'ready', metadata: readyMetadata(uuid(1)) });
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Close image viewer"');
    expect(html).toContain('src="/api/media/00000001-0000-4000-8000-000000000000/viewer"');
    expect(html).toContain('alt="Image event1_image1 (1 of 3) attached to observation #42"');
    expect(html).toContain('Image 1 of 3');
    expect(html).toContain('screenshot-v1');
    expect(html).toContain('1280 × 720');
    expect(html).toContain('200.0 KiB');
    expect(html).toContain(formatDate(1790000000000));
    expect(html).toContain('Inspected by the observer');
    // Source availability comes only from the owner-only details route.
    expect(html).not.toContain('Source file');
    expect(html).toContain('Show source details');
    // First image: previous is disabled; next is enabled.
    expect(html).toMatch(/aria-label="Previous image" disabled=""/);
    expect(html).not.toMatch(/aria-label="Next image" disabled=""/);
    for (const forbidden of FORBIDDEN) expect(html).not.toContain(forbidden);
  });

  it('shows the owner-only locator only after an explicit details request', () => {
    const html = dialog({ kind: 'ready', metadata: readyMetadata(uuid(2)) }, 1, {
      id: uuid(2), platform: 'claude-code', sourceShape: 'trusted_tool_file',
      sourceLocatorPath: '/Users/me/shot.png', sourceAvailability: 'file_missing',
    });
    expect(html).toContain('/Users/me/shot.png');
    expect(html).toContain('Source file no longer available; converted copy retained');
    expect(html).toContain('Not inspected (stored only)');
    expect(html).not.toContain('Show source details');
  });

  it('labels a replica as synced from another device, never as an inline image', () => {
    const html = dialog({ kind: 'ready', metadata: readyMetadata(uuid(3)) }, 2, {
      id: uuid(3), platform: null, sourceShape: null, sourceLocatorPath: null, sourceAvailability: 'converted_only',
    });
    expect(html).toContain('Synced from another device; converted copy retained');
    expect(html).not.toContain('inline image');
    expect(html).not.toContain('Source file<');
  });

  it('offers Retry once bounded polling of a pending or downloading image stops', () => {
    expect(canRetryMediaState({ kind: 'pending' })).toBe(false);
    expect(canRetryMediaState({ kind: 'downloading' })).toBe(false);
    expect(canRetryMediaState({ kind: 'pending', stalled: true })).toBe(true);
    expect(canRetryMediaState({ kind: 'downloading', stalled: true })).toBe(true);
    const stalled = dialog({ kind: 'downloading', stalled: true });
    expect(stalled).toContain('Still downloading');
    expect(stalled).toContain('>Retry<');
    const strip = render(<ObservationMediaStripView observationId={1} media={mediaWith(2)} onOpen={noop} onRetry={noop} onImageError={noop}
      states={{ [uuid(1)]: { kind: 'pending', stalled: true }, [uuid(2)]: { kind: 'pending' } }} />);
    expect(strip).toContain('Still processing');
    expect(strip.match(/>Retry</g)).toHaveLength(1);
  });

  it('a failed thumbnail does not hide the separately readable full-size image', () => {
    const ready: MediaDisplayState = { kind: 'ready', metadata: readyMetadata(uuid(1)) };
    const thumbFailed = withImageLoadError(ready, 'llm');
    const strip = render(<ObservationMediaStripView observationId={1} media={mediaWith(1)} onOpen={noop} onRetry={noop} onImageError={noop}
      states={{ [uuid(1)]: thumbFailed }} />);
    expect(strip).not.toContain('<img');
    expect(strip).toContain('>Retry<');
    const gallery = dialog(thumbFailed);
    expect(gallery).toContain('src="/api/media/00000001-0000-4000-8000-000000000000/viewer"');
    // The full-size image failing too leaves a retryable error in the gallery.
    const bothFailed = dialog(withImageLoadError(thumbFailed, 'viewer'));
    expect(bothFailed).not.toContain('<img');
    expect(bothFailed).toContain('>Retry<');
    // A non-ready state that fails to load is a plain read error.
    expect(withImageLoadError({ kind: 'loading' }, 'llm')).toEqual({ kind: 'error', code: 'image_load_failed' });
  });

  it('renders loading, pending and error states without an image, with retry on error', () => {
    expect(dialog({ kind: 'loading' })).toContain('Loading…');
    expect(dialog({ kind: 'downloading' }, 2)).toContain('Downloading…');
    expect(dialog({ kind: 'downloading' }, 2)).toMatch(/aria-label="Next image" disabled=""/);
    const error = dialog({ kind: 'error', code: 'storage_unavailable' });
    expect(error).toContain('Couldn’t load');
    expect(error).toContain('>Retry<');
    expect(error).not.toContain('<img');
    expect(error).not.toContain('Show source details');
  });
});

describe('formatMediaBytes', () => {
  it('never reads 1024.0 KiB: a size that rounds up to a mebibyte is shown as one', () => {
    // The unit was chosen before the figure was rounded, so the last half KiB under a mebibyte read
    // "1024.0 KiB" while the next byte read "1.00 MiB". The size is on the lightbox and on every tile.
    expect(formatMediaBytes(1024 * 1024 - 1)).toBe('1.00 MiB');
    // One tenth of a KiB below the boundary is where one decimal place rounds up to 1024.0.
    expect(formatMediaBytes(1024 * 1024 - 51)).toBe('1.00 MiB');
    expect(formatMediaBytes(1024 * 1024)).toBe('1.00 MiB');
    // Any further down, the figure still rounds below the next unit and keeps KiB.
    expect(formatMediaBytes(1024 * 1024 - 52)).toBe('1023.9 KiB');
  });

  it('leaves every reading that was already right alone', () => {
    expect(formatMediaBytes(0)).toBe('0 B');
    expect(formatMediaBytes(1023)).toBe('1023 B');
    expect(formatMediaBytes(1536)).toBe('1.5 KiB');
    expect(formatMediaBytes(200 * 1024)).toBe('200.0 KiB');
    expect(formatMediaBytes(2.5 * 1024 * 1024)).toBe('2.50 MiB');
  });
});
