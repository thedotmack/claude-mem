import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  GENERATED_MODULE, TRIMMED_FIXTURE, sampleSubFocuses, sampleSubFocusesModule, trimmedSnapshotWithSubFocuses,
} from '../../../src/ui/my-work/scripts/sample-sub-focuses';
import { SAMPLE_REQUESTS } from '../../../src/ui/my-work/src/data';
import { SAMPLE_FOCUS_AREAS } from '../../../src/ui/my-work/src/data-goals';
import { areaRequests, requestsPlacedIn } from '../../../src/ui/my-work/src/live/area-page';
import { toWorkModel } from '../../../src/ui/my-work/src/live/to-work-model';

/**
 * Design pass Phase 8: the sample's sub focuses (src/ui/my-work/src/data-sub-focuses.ts) and the trimmed fixture's are
 * what my-focus.mjs's row builders and reducer make from the router answer in scripts/sample-sub-focuses.ts, never typed
 * by hand as if they were live. If one of these fails, run `bun scripts/sample-sub-focuses.ts --write` in src/ui/my-work.
 */
describe('the sample and the trimmed fixture serve the sub focuses the worker\'s own code makes', () => {
  it('data-sub-focuses.ts is exactly what the generator writes', () => {
    expect(readFileSync(GENERATED_MODULE, 'utf8')).toBe(sampleSubFocusesModule());
  });

  it('the trimmed fixture\'s areas and placements are exactly what the generator writes, its other records untouched', () => {
    const fixture = JSON.parse(readFileSync(TRIMMED_FIXTURE, 'utf8'));
    expect(trimmedSnapshotWithSubFocuses(fixture)).toEqual(fixture);
  });

  it('the sample\'s Viewer opens into two cards, with the one-request sub focus and the ungrouped request under More', () => {
    const { subFocusOfRequest } = sampleSubFocuses();
    // Every sample request carries the sub focus the generator placed it in, and no other.
    for (const request of SAMPLE_REQUESTS) expect([request.id, request.subFocusId]).toEqual([request.id, subFocusOfRequest[request.id]]);
    const viewer = SAMPLE_FOCUS_AREAS.find((area) => area.id === 'fa-viewer')!;
    const shown = areaRequests(viewer, requestsPlacedIn(viewer.id, SAMPLE_FOCUS_AREAS, SAMPLE_REQUESTS));
    expect(shown.cards.map((card) => [card.subFocus.name, card.members.map((member) => member.id)])).toEqual([['Live updates', ['r1', 'r6']], ['Cards and lists', ['r4', 'r7']]]);
    expect(shown.more.map((request) => request.id)).toEqual(['r8', 'r9']);
    expect(viewer.subFocuses!.map((subFocus) => subFocus.name)).toContain('Release notes');
  });

  it('the trimmed fixture maps to an area that opens into cards, as the mapper reads it', () => {
    const fixture = JSON.parse(readFileSync(TRIMMED_FIXTURE, 'utf8'));
    const model = toWorkModel(fixture, Date.parse(fixture.generatedAt));
    const [area] = model.focusAreas;
    const shown = areaRequests(area, requestsPlacedIn(area.id, model.focusAreas, model.requests));
    expect(shown.cards.map((card) => card.subFocus.name)).toEqual(['Seed list', 'Watering reminders']);
    expect(shown.cards.flatMap((card) => card.members).length + shown.more.length).toBe(shown.open.length);
  });
});
