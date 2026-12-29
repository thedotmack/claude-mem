// SPDX-License-Identifier: Apache-2.0
// Layer 3's scheduling: after a turn's archive is complete, wait, then look up
// the turn's miss and hand it to the memory observer at most once. Only a real
// miss of this device starts a hand-over; nothing runs at start, after
// shutdown, or again for the same miss. The observer's answer is read once its
// session is idle.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { saveArchivedTurn } from '../../../src/services/sqlite/transcript-archive.js';
import { appendTopOfMindMiss, readTopOfMindItems, writeTopOfMindObservation } from '../../../src/services/top-of-mind/top-of-mind.js';
import { topOfMindJobKey } from '../../../src/services/top-of-mind/layer3-store.js';
import {
  LAYER3_MAX_WAITING, LAYER3_SOURCES_CHECK_MS, TopOfMindLayer3Service, type Layer3Reobservation, type Layer3ServiceDeps,
} from '../../../src/services/top-of-mind/layer3.js';
import { TOP_OF_MIND_REOBSERVE_BACKUP } from '../../../src/shared/top-of-mind-reobserve.js';

const CONTENT = 'content-svc';
/** Top of mind on, capture and the archive on (their shipped defaults). */
const ON = { CLAUDE_MEM_TOP_OF_MIND: 'true', CLAUDE_MEM_OBSERVER_ENABLED: 'true', CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: 'true' };
let store: SessionStore;
let sessionDbId: number;
let handed: Layer3Reobservation[];
let captured: Array<Record<string, string | number>>;
let shuttingDown: boolean;
let busyChecks: number[];
let busy: (id: number) => boolean;
let wrote: number;

/** The observer's own ingest and queue, stubbed: it takes the tool event and writes the tool_uses row its observation links to. */
const reobserve: Layer3ServiceDeps['reobserve'] = async input => {
  handed.push(input);
  store.upsertToolUse({
    toolUseId: input.toolUseId, contentSessionId: input.contentSessionId, sessionDbId, project: 'proj', platformSource: input.platformSource,
    toolName: input.toolName, toolInput: JSON.stringify(input.toolInput), toolResponse: TOP_OF_MIND_REOBSERVE_BACKUP,
  });
  return { queued: true };
};

/** The observer answers a hand-over as ResponseProcessor does: stores its observation, links it to the tool use, commits it. */
function observerWrites(input: Layer3Reobservation, withObservation = true): void {
  if (withObservation) {
    const id = store.storeObservation('memory-svc', 'proj', {
      type: 'discovery', title: 'Rotated the signing key', subtitle: null, narrative: 'Ran scripts/rotate-key.sh and it worked.',
      facts: [], concepts: [], files_read: [], files_modified: [],
    }, 1, 0, Date.now()).id;
    store.linkToolUsesToObservation({ contentSessionId: input.contentSessionId, platformSource: input.platformSource, toolUseIds: [input.toolUseId], observationId: id, memorySessionId: 'memory-svc' });
  }
  store.markCommittedToolUses({ platformSource: input.platformSource, contentSessionId: input.contentSessionId, toolUseIds: [input.toolUseId] });
}

function service(overrides: Partial<Layer3ServiceDeps> = {}): TopOfMindLayer3Service {
  return new TopOfMindLayer3Service({
    store: () => store,
    settings: () => ON,
    reobserve,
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

const outcomes = () => captured.map(props => props.outcome);

beforeEach(() => {
  store = new SessionStore(':memory:', { syncOpsEnabled: false });
  store.setLocalSyncDeviceId('device-a');
  sessionDbId = store.createSDKSession(CONTENT, 'proj', 'rotate', undefined, 'claude');
  store.updateMemorySessionId(sessionDbId, 'memory-svc');
  handed = [];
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
    expect(handed).toHaveLength(0);
    expect(captured).toEqual([]);
  });

  it('waits after the Stop, then hands a real miss to the observer once; a turn with no miss hands nothing over', async () => {
    archivedTurn(1);
    archivedTurn(2);
    miss(1);
    // A long wait, so only checkAnswersNow reads the observer's answer here.
    const layer3 = service({ delayMs: 60_000 });
    layer3.onTurnArchived(turn(1));
    layer3.onTurnArchived(turn(2));
    layer3.onTurnArchived(turn(1));
    expect(layer3.pendingCount()).toBe(2);
    await layer3.runNow();
    expect(handed).toHaveLength(1);
    // The missed turn's reply, and the other turn's reply that matches the job.
    expect(captured).toEqual([expect.objectContaining({ outcome: 'reobserved', evidence_events: 2 })]);
    expect(captured[0]).not.toHaveProperty('layer3_runner');
    expect(captured[0]).not.toHaveProperty('layer3_calls');
    expect(wrote).toBe(1);
    // The observer's answer is looked for once its session is idle.
    expect(layer3.pendingCount()).toBe(1);
    observerWrites(handed[0]);
    layer3.checkAnswersNow();
    expect(outcomes()).toEqual(['reobserved', 'learned']);
    expect(layer3.pendingCount()).toBe(0);
    expect(wrote).toBe(2);
  });

  it('never hands the same turn over twice, even once the observer answered with nothing', async () => {
    archivedTurn(1);
    miss(1);
    const layer3 = service({ delayMs: 60_000 });
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    observerWrites(handed[0], false);
    layer3.checkAnswersNow();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    await Bun.sleep(20);
    expect(handed).toHaveLength(1);
    expect(outcomes()).toEqual(['reobserved', 'nothing_found']);
    layer3.stop();
  });

  it('finds a miss written after the Stop (a slow ask), because it looks when the wait is over', async () => {
    archivedTurn(1);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    miss(1);
    await layer3.runNow();
    expect(handed).toHaveLength(1);
    layer3.stop();
  });

  it('waits again while the session is busy, at most three times, then runs', async () => {
    archivedTurn(1);
    miss(1);
    busy = () => true;
    let checksAtHandOver = -1;
    const layer3 = service({ reobserve: input => { checksAtHandOver = busyChecks.length; return reobserve(input); } });
    layer3.onTurnArchived(turn(1));
    expect(layer3.pendingCount()).toBe(1);
    const deadline = Date.now() + 2_000;
    while (handed.length === 0 && Date.now() < deadline) await Bun.sleep(5);
    await layer3.idle();
    expect(checksAtHandOver).toBe(4);
    expect(handed).toHaveLength(1);
    layer3.stop();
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
    expect(handed).toHaveLength(0);
  });

  it('never runs a miss pulled from another device', async () => {
    archivedTurn(1);
    const id = miss(1);
    store.db.prepare("UPDATE observations SET origin_device_id = 'device-b', origin_local_id = '9' WHERE id = ?").run(id!);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(handed).toHaveLength(0);
    expect(captured).toEqual([]);
  });

  it('counts a turn off when layer 3 or top of mind is off, and makes no call', async () => {
    archivedTurn(1);
    miss(1);
    const layer3 = service({ settings: () => ({ ...ON, CLAUDE_MEM_TOP_OF_MIND_LAYER3: 'false' }) });
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(handed).toHaveLength(0);
    expect(outcomes()).toEqual(['skipped_disabled']);
  });

  it('lets ordinary turns wait without taking a queue place, so a real miss after them still runs', async () => {
    const layer3 = service();
    for (let n = 1; n <= 10; n++) layer3.onTurnArchived(turn(n));
    archivedTurn(20);
    miss(20);
    layer3.onTurnArchived(turn(20));
    const deadline = Date.now() + 2_000;
    while (handed.length === 0 && Date.now() < deadline) await Bun.sleep(5);
    await layer3.idle();
    expect(handed).toHaveLength(1);
    expect(outcomes()).toEqual(['reobserved']);
    layer3.stop();
  });

  it('holds at most 64 waiting turns; a miss past that skips the wait and is still handed over, never dropped', async () => {
    const layer3 = service({ delayMs: 60_000 });
    for (let n = 1; n <= LAYER3_MAX_WAITING; n++) layer3.onTurnArchived(turn(n));
    archivedTurn(100);
    miss(100);
    layer3.onTurnArchived(turn(100));
    await layer3.idle();
    expect(handed).toHaveLength(1);
    expect(outcomes()).toEqual(['reobserved']);
    expect(outcomes()).not.toContain('skipped_busy');
    layer3.stop();
    expect(layer3.pendingCount()).toBe(0);
  });

  it('queues every turn with a real miss, however many: none is dropped for a full queue', async () => {
    const layer3 = service();
    for (let n = 1; n <= 12; n++) { archivedTurn(n); miss(n, `job number ${n}`); }
    for (let n = 1; n <= 12; n++) layer3.onTurnArchived(turn(n));
    await layer3.runNow();
    expect(outcomes()).not.toContain('skipped_busy');
    expect(handed).toHaveLength(12);
    layer3.stop();
  });

  it('hands a new miss over even when the job was re-observed with nothing found a moment ago: no wait between misses', async () => {
    archivedTurn(1);
    writeTopOfMindObservation(store, {
      v: 1, event: 'layer3', event_id: 'run-recent', at_epoch: Date.now() - 60_000,
      layer3: { job: 'rotate the signing key', key: topOfMindJobKey('rotate the signing key'), outcome: 'nothing_found', miss_event_ids: [] },
    }, { title: 'Top of mind: layer 3', narrative: 'Layer 3 nothing found' });
    miss(1);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(outcomes()).toEqual(['reobserved']);
    expect(handed).toHaveLength(1);
    layer3.stop();
  });

  it('hands a later turn\'s miss of the same job over too, even when it was written before the first hand-over', async () => {
    archivedTurn(1);
    archivedTurn(2);
    miss(1);
    miss(2);
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    layer3.onTurnArchived(turn(2));
    await layer3.runNow();
    expect(handed.map(input => input.promptNumber)).toEqual([1, 2]);
    expect(outcomes()).toEqual(['reobserved', 'reobserved']);
    layer3.stop();
  });

  it('hands each different miss of one turn over once: the prompt\'s own and an agent\'s', async () => {
    archivedTurn(1);
    miss(1, 'rotate the signing key');
    miss(1, 'publish the release notes');
    miss(1, 'rotate the signing key');
    const layer3 = service();
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(handed.map(input => input.toolInput.job)).toEqual(['rotate the signing key', 'publish the release notes']);
    expect(outcomes()).toEqual(['reobserved', 'reobserved']);
    // A repeated Stop of the same turn hands nothing over again.
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    expect(handed).toHaveLength(2);
    layer3.stop();
  });

  it('turns off a learned node whose sources were deleted at a later Stop, at most hourly, with no new miss and layer 3 off', async () => {
    let now = Date.now();
    let settings: Record<string, string> = ON;
    archivedTurn(1);
    miss(1);
    const layer3 = service({ now: () => now, settings: () => settings, delayMs: 60_000 });
    layer3.onTurnArchived(turn(1));
    await layer3.runNow();
    observerWrites(handed[0]);
    layer3.checkAnswersNow();
    await Bun.sleep(5);
    expect(outcomes()).toEqual(['reobserved', 'learned']);
    const learnedStatus = () => readTopOfMindItems(store.db, 'device-a').find(item => item.setBy === 'layer3')?.status;
    expect(learnedStatus()).toBe('on');

    // The session's turn is deleted (its archive goes with it), and the user turns layer 3 off.
    store.db.prepare('DELETE FROM transcript_events WHERE session_db_id = ? AND prompt_number = 1').run(sessionDbId);
    settings = { ...ON, CLAUDE_MEM_TOP_OF_MIND_LAYER3: 'false' };
    // Within the hour: the check already ran at the first Stop, so nothing changes yet.
    layer3.onTurnArchived(turn(2));
    await Bun.sleep(5);
    expect(learnedStatus()).toBe('on');
    // An hour on, any Stop runs the check: no observer work, no miss needed.
    now += LAYER3_SOURCES_CHECK_MS;
    layer3.onTurnArchived(turn(3));
    await Bun.sleep(5);
    expect(learnedStatus()).toBe('off');
    expect(outcomes()).toEqual(['reobserved', 'learned', 'turned_off_sources']);
    expect(handed).toHaveLength(1);
    expect(wrote).toBe(3);
    layer3.stop();
  });

  it('counts a turn waiting out its delay for the idle exit, but not for the update check', () => {
    const layer3 = service({ delayMs: 60_000 });
    layer3.onTurnArchived(turn(1));
    expect(layer3.pendingCount()).toBe(1);
    expect(layer3.activeCount()).toBe(0);
    layer3.stop();
  });
});
