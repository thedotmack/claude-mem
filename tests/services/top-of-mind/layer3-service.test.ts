// SPDX-License-Identifier: Apache-2.0
// Layer 3's scheduling: after a turn's archive is complete, wait, then look up
// the turn's miss and run at most once. Only a real miss of this device starts
// a run; nothing runs at start, after shutdown, or again after a failure.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { saveArchivedTurn } from '../../../src/services/sqlite/transcript-archive.js';
import { appendTopOfMindMiss, readTopOfMindItems, writeTopOfMindObservation } from '../../../src/services/top-of-mind/top-of-mind.js';
import { topOfMindJobKey } from '../../../src/services/top-of-mind/layer3-store.js';
import {
  LAYER3_MAX_PENDING, LAYER3_MAX_WAITING, LAYER3_SOURCES_CHECK_MS, TopOfMindLayer3Service, type Layer3ServiceDeps,
} from '../../../src/services/top-of-mind/layer3.js';
import type { ConversationObserverInput } from '../../../src/services/worker/conversation-observation.js';

const CONTENT = 'content-svc';
/** Top of mind on, capture and the archive on (their shipped defaults). */
const ON = { CLAUDE_MEM_TOP_OF_MIND: 'true', CLAUDE_MEM_OBSERVER_ENABLED: 'true', CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: 'true' };
let store: SessionStore;
let sessionDbId: number;
let calls: number;
let answer: (evidence: string) => string;
let captured: Array<Record<string, string | number>>;
let shuttingDown: boolean;
let busyChecks: number[];
let busy: (id: number) => boolean;
let wrote: number;

/** The user's own configured observer, stubbed: it gets the evidence JSON after the instructions. */
const observer = async (input: ConversationObserverInput) => {
  calls++;
  return { text: answer(input.prompt.slice(input.prompt.indexOf('{"job"'))) };
};

function service(overrides: Partial<Layer3ServiceDeps> = {}): TopOfMindLayer3Service {
  return new TopOfMindLayer3Service({
    store: () => store,
    settings: () => ON,
    configured: () => observer,
    readHealth: () => null,
    hasActiveOrPendingWork: id => { busyChecks.push(id); return busy(id); },
    isShuttingDown: () => shuttingDown,
    afterWrite: () => { wrote++; },
    capture: props => { captured.push(props); },
    delayMs: 5,
    ...overrides,
  });
}

const turn = (promptNumber: number) => ({ sessionDbId, contentSessionId: CONTENT, promptNumber, platformSource: 'claude' });

function archivedTurn(promptNumber: number): void {
  store.saveUserPrompt(CONTENT, promptNumber, 'rotate the signing key', sessionDbId);
  saveArchivedTurn(store.db, { sessionDbId, promptNumber, events: [
    { role: 'user', text: 'Rotate the signing key' },
    { role: 'assistant', text: 'Ran scripts/rotate-key.sh and it worked.' },
  ] });
}
const miss = (promptNumber: number, job = 'rotate the signing key', at = Date.now()) =>
  appendTopOfMindMiss(store, { job, contentSessionId: CONTENT, promptNumber, platformSource: 'claude' }, at);

const learnsTheScript = (evidence: string) => {
  const event = (JSON.parse(evidence) as { events: Array<{ eventId: number; text: string }> }).events.find(entry => entry.text.includes('scripts/rotate-key.sh'))!;
  return JSON.stringify({ findings: [{ text: 'Run scripts/rotate-key.sh', evidence: [{ eventId: event.eventId, quote: 'Ran scripts/rotate-key.sh and it worked' }], sourceObservationIds: [] }] });
};
const outcomes = () => captured.map(props => props.outcome);

beforeEach(() => {
  store = new SessionStore(':memory:', { syncOpsEnabled: false });
  store.setLocalSyncDeviceId('device-a');
  sessionDbId = store.createSDKSession(CONTENT, 'proj', 'rotate', undefined, 'claude');
  calls = 0;
  answer = () => '{"findings":[]}';
  captured = [];
  shuttingDown = false;
  busyChecks = [];
  busy = () => false;
  wrote = 0;
});
afterEach(() => store.close());

describe('TopOfMindLayer3Service', () => {
  it('runs nothing when it is built: no startup sweep over old misses', async () => {
    archivedTurn(1);
    miss(1);
    const layer3 = service();
    await layer3.runNow();
    expect(calls).toBe(0);
    expect(captured).toEqual([]);
  });

  it('waits after the Stop, then runs once for a real miss; a turn with no miss makes no call and sends nothing', async () => {
    archivedTurn(1);
    archivedTurn(2);
    miss(1);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    layer3.onTurnArchived(turn(2));
    layer3.onTurnArchived(turn(1));
    expect(layer3.pendingCount()).toBe(2);
    await layer3.runNow();
    expect(calls).toBe(1);
    expect(captured).toEqual([expect.objectContaining({ outcome: 'nothing_found', layer3_runner: 'configured', layer3_calls: 1 })]);
    expect(layer3.pendingCount()).toBe(0);
    expect(wrote).toBe(1);
  });

  it('runs two misses for one job once: the run lists both, so the second turn adds nothing', async () => {
    archivedTurn(1);
    archivedTurn(2);
    miss(1, 'rotate the signing key');
    miss(2, 'Rotate the signing key');
    answer = learnsTheScript;
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    layer3.onTurnArchived(turn(2));
    await layer3.runNow();
    expect(calls).toBe(1);
    expect(outcomes()).toEqual(['learned']);
  });

  it('never runs the same turn twice, even after a failure', async () => {
    archivedTurn(1);
    miss(1);
    answer = () => 'not json';
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    await Bun.sleep(20);
    expect(calls).toBe(1);
    expect(outcomes()).toEqual(['failed']);
  });

  it('finds a miss written after the Stop (a slow ask), because it looks when the wait is over', async () => {
    archivedTurn(1);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    miss(1);
    await layer3.runNow();
    expect(calls).toBe(1);
  });

  it('waits again while the session is busy, at most three times, then runs', async () => {
    archivedTurn(1);
    miss(1);
    busy = () => true;
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    expect(layer3.pendingCount()).toBe(1);
    const deadline = Date.now() + 2_000;
    while (calls === 0 && Date.now() < deadline) await Bun.sleep(5);
    await layer3.idle();
    expect(busyChecks.length).toBe(4);
    expect(calls).toBe(1);
    expect(layer3.pendingCount()).toBe(0);
  });

  it('does nothing after shutdown', async () => {
    archivedTurn(1);
    miss(1);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    shuttingDown = true;
    await Bun.sleep(20);
    layer3.onTurnArchived(turn(1));
    await layer3.idle();
    expect(calls).toBe(0);
  });

  it('never runs a miss pulled from another device', async () => {
    archivedTurn(1);
    const id = miss(1);
    store.db.prepare("UPDATE observations SET origin_device_id = 'device-b', origin_local_id = '9' WHERE id = ?").run(id!);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(calls).toBe(0);
    expect(captured).toEqual([]);
  });

  it('counts a turn off when layer 3 or top of mind is off, and makes no call', async () => {
    archivedTurn(1);
    miss(1);
    const layer3 = service({ settings: () => ({ ...ON, CLAUDE_MEM_TOP_OF_MIND_LAYER3: 'false' }) });
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(calls).toBe(0);
    expect(outcomes()).toEqual(['skipped_disabled']);
  });

  it('lets ordinary turns wait without taking a queue place, so a real miss after them still runs', async () => {
    const layer3 = service();
    for (let n = 1; n <= LAYER3_MAX_PENDING + 2; n++) layer3.onTurnArchived(turn(n));
    archivedTurn(20);
    miss(20);
    layer3.onTurnArchived(turn(20));
    const deadline = Date.now() + 2_000;
    while (calls === 0 && Date.now() < deadline) await Bun.sleep(5);
    await layer3.idle();
    expect(calls).toBe(1);
    expect(outcomes()).toEqual(['nothing_found']);
  });

  it('holds at most 64 waiting turns; a miss past that is dropped and counted', async () => {
    const layer3 = service({ delayMs: 60_000 });
    for (let n = 1; n <= LAYER3_MAX_WAITING; n++) layer3.onTurnArchived(turn(n));
    archivedTurn(100);
    miss(100);
    layer3.onTurnArchived(turn(100));
    expect(layer3.pendingCount()).toBe(LAYER3_MAX_WAITING);
    expect(outcomes()).toEqual(['skipped_busy']);
    layer3.stop();
    expect(layer3.pendingCount()).toBe(0);
  });

  it('runs again for a job searched with nothing found 8 days ago, but not 2 days ago', async () => {
    archivedTurn(1);
    archivedTurn(2);
    const record = (at: number) => writeTopOfMindObservation(store, {
      v: 1, event: 'layer3', event_id: `run-${at}`, at_epoch: at,
      layer3: { job: 'rotate the signing key', key: topOfMindJobKey('rotate the signing key'), outcome: 'nothing_found', runner: 'configured', calls: 1, miss_event_ids: [] },
    }, { title: 'Top of mind: layer 3', narrative: 'Layer 3 nothing found' });
    record(Date.now() - 2 * 86_400_000);
    miss(1);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(outcomes()).toEqual(['skipped_recent']);

    store.db.prepare("DELETE FROM observations WHERE json_extract(metadata, '$.cmem_tom_v1.event') = 'layer3'").run();
    record(Date.now() - 8 * 86_400_000);
    miss(2);
    layer3.onTurnArchived(turn(2));
    await layer3.runNow();
    expect(outcomes()).toEqual(['skipped_recent', 'nothing_found']);
    expect(calls).toBe(1);
  });
  it('turns off a learned node whose sources were deleted at a later Stop, at most hourly, with no new miss and layer 3 off', async () => {
    let now = Date.now();
    let settings: Record<string, string> = ON;
    archivedTurn(1);
    miss(1);
    answer = learnsTheScript;
    const layer3 = service({ now: () => now, settings: () => settings });
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    await Bun.sleep(5);
    expect(outcomes()).toEqual(['learned']);
    const learnedStatus = () => readTopOfMindItems(store.db, 'device-a').find(item => item.setBy === 'layer3')?.status;
    expect(learnedStatus()).toBe('on');

    // The session's turn is deleted (its archive goes with it), and the user turns layer 3 off.
    store.db.prepare('DELETE FROM transcript_events WHERE session_db_id = ? AND prompt_number = 1').run(sessionDbId);
    settings = { ...ON, CLAUDE_MEM_TOP_OF_MIND_LAYER3: 'false' };
    // Within the hour: the check already ran at the first Stop, so nothing changes yet.
    layer3.onTurnArchived(turn(2));
    await Bun.sleep(5);
    expect(learnedStatus()).toBe('on');
    // An hour on, any Stop runs the free check: no model call, no miss needed.
    now += LAYER3_SOURCES_CHECK_MS;
    layer3.onTurnArchived(turn(3));
    await Bun.sleep(5);
    expect(learnedStatus()).toBe('off');
    expect(outcomes()).toEqual(['learned', 'turned_off_sources']);
    expect(calls).toBe(1);
    expect(wrote).toBe(2);
  });

  it('counts a turn waiting out its delay for the idle exit, but not for the update check', () => {
    const layer3 = service({ delayMs: 60_000 });
    layer3.onTurnArchived(turn(1));
    expect(layer3.pendingCount()).toBe(1);
    expect(layer3.activeCount()).toBe(0);
    layer3.stop();
  });
});
