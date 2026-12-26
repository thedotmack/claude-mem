import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { mcpAppFromServer, mcpAppFromTool } from '../../src/shared/mcp-app.js';
import {
  backfillDays,
  clearTeamApps,
  isCutoffSaved,
  readTeamApps,
  recordTeamAppAsk,
  takeTeamAppAsks,
  teamAppHold,
  heldSince,
  withMemberships,
  writeTeamApps,
  type TeamApps,
} from '../../src/shared/team-apps.js';

const UUID = '079af4b6-e7ac-4b50-ad43-f74c59bcca56';
const membership = (id: string, broadcasting: boolean, projects: string[] | null) =>
  ({ id, name: id, role: 'member', broadcasting, projects, seatsUsed: null, seatLimit: null });

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cmem-team-apps-'));
  file = join(dir, 'teambrain-apps.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const saved = (change: Partial<TeamApps> = {}): TeamApps => ({
  version: 1,
  teams: ['team_1'],
  projects: ['acme-web'],
  checkedAt: 1_000,
  apps: { linear: { label: 'Linear', included: true }, slack: { label: 'Slack', included: false } },
  asks: {},
  ...change,
});

describe('which app a tool belongs to', () => {
  it('gives one app for the same service however it was connected', () => {
    const slack = { key: 'slack', label: 'Slack' };
    expect(mcpAppFromTool('mcp__claude_ai_Slack__send_message')).toEqual(slack);
    expect(mcpAppFromServer('claude.ai Slack')).toEqual(slack);
    expect(mcpAppFromTool(`mcp__${UUID}__slack_send`, { connectors: new Map([[UUID, 'Slack']]), servers: [] })).toEqual(slack);
    expect(mcpAppFromTool('mcp__slack__post')?.key).toBe('slack');
    expect(mcpAppFromTool('mcp__claude_ai_Google_Drive__read')).toEqual({ key: 'google-drive', label: 'Google Drive' });
  });

  it('names the app behind the Codex connector gateway, not the gateway', () => {
    expect(mcpAppFromTool('mcp__codex_apps__gmail__search_emails')).toEqual({ key: 'gmail', label: 'gmail' });
  });

  it('keeps a connector whose name is unknown apart, without inventing one', () => {
    expect(mcpAppFromTool(`mcp__${UUID}__slack_send`)).toEqual({ key: 'connector-079af4b6', label: 'Unnamed connector (079af4b6)' });
  });

  it('is not an app: built-in tools, the host\'s own servers, and claude-mem', () => {
    for (const tool of ['Bash', 'mcp__ccd_session__mark_chapter', 'mcp__Claude_Browser__navigate', 'mcp__claude-in-chrome__navigate',
      'mcp__codex_app__read_thread', 'mcp__plugin_claude-mem_mcp-search__search', 'mcp__cmem__save_memory', 'mcp__broken']) {
      expect(mcpAppFromTool(tool)).toBeNull();
    }
  });

  it('keeps names in other scripts distinct', () => {
    expect(mcpAppFromServer('日程')?.key).toBe('日程');
    expect(mcpAppFromServer('---')).toBeNull();
  });
});

describe('what stays out of a connected folder', () => {
  const linear = { key: 'linear', label: 'Linear' };
  const slack = { key: 'slack', label: 'Slack' };
  const granola = { key: 'granola', label: 'Granola' };

  it('holds nothing until a choice was saved', () => {
    expect(readTeamApps(file)).toBeNull();
    expect(teamAppHold(null, 'acme-web', slack)).toBeNull();
  });

  it('saves an included app, holds a left-out one and one never asked about', () => {
    expect(teamAppHold(saved(), 'acme-web', linear)).toBeNull();
    expect(teamAppHold(saved(), 'acme-web', slack)).toBe('left_out');
    expect(teamAppHold(saved(), 'acme-web', granola)).toBe('undecided');
  });

  it('matches a connected folder as cmem.ai does: any case, its worktrees, and the other repositories cmem.ai shares with it', () => {
    expect(teamAppHold(saved(), 'Acme-Web/feature-x', slack)).toBe('left_out');
    expect(teamAppHold(saved({ projects: null }), 'anything', slack)).toBe('left_out');
    expect(teamAppHold(saved({ projects: ['acme/web'] }), 'acme/web/wt-1', slack)).toBe('left_out');
    // cmem.ai groups by the first segment, so sharing acme/web shares acme/api too.
    expect(teamAppHold(saved({ projects: ['acme/web'] }), 'acme/api', slack)).toBe('left_out');
  });

  it('leaves folders that are not connected alone', () => {
    expect(teamAppHold(saved(), 'personal-site', slack)).toBeNull();
    expect(teamAppHold(saved({ projects: [] }), 'acme-web', slack)).toBeNull();
  });

  it('holds every app when the saved choice cannot be read', () => {
    for (const broken of ['{', '[]', '{"version":1,"projects":"all"}', '{"version":2}']) {
      writeFileSync(file, broken);
      expect(teamAppHold(readTeamApps(file), 'acme-web', linear)).toBe('undecided');
    }
  });
});

describe('following what cmem.ai says is shared', () => {
  it('takes every sharing team\'s folders together', () => {
    const apps = saved({ teams: ['team_1', 'team_2'] });
    expect(withMemberships(apps, [membership('team_1', true, ['a']), membership('team_2', true, ['b'])], 5))
      .toMatchObject({ projects: ['a', 'b'], checkedAt: 5, apps: apps.apps });
    expect(withMemberships(apps, [membership('team_1', true, ['a']), membership('team_2', true, null)], 5).projects).toBeNull();
    expect(withMemberships(apps, [membership('team_1', false, null)], 5).projects).toEqual([]);
  });

  it('never carries an included app over to a team it was not chosen for, while preserving prior teams', () => {
    const asked = saved({ asks: { granola: { label: 'Granola', project: 'a', told: true } } });
    expect(withMemberships(asked, [membership('team_9', true, ['a'])], 5)).toEqual(saved({ teams: ['team_9'], projects: ['a'], checkedAt: 5, apps: {}, heldSince: 5 }));

    const multi = withMemberships(saved({ projects: ['acme-web'] }), [
      membership('team_1', true, ['acme-web']),
      membership('team_2', true, ['beta-api']),
    ], 5);
    expect(multi.byTeam?.team_1).toEqual(saved().apps);
    expect(multi.byTeam?.team_2).toBeUndefined();
    expect(teamAppHold(multi, 'acme-web', { key: 'linear', label: 'Linear' })).toBeNull();
    expect(teamAppHold(multi, 'acme-web', { key: 'slack', label: 'Slack' })).toBe('left_out');
    expect(teamAppHold(multi, 'beta-api', { key: 'linear', label: 'Linear' })).toBe('undecided');
  });
});

describe('since when left-out apps were held back everywhere they are now', () => {
  const held = saved({ projects: ['a', 'b'], heldSince: 100 });
  const since = (before: TeamApps | null, change: Partial<TeamApps>) => heldSince(before, { ...held, ...change }, 900);

  it('stays when the same or fewer things are held back', () => {
    expect(since(held, {})).toBe(100);
    expect(since(held, { projects: ['a'] })).toBe(100);
    expect(since(held, { projects: ['A/some-branch'] })).toBe(100);
    expect(since(held, { apps: { linear: { label: 'Linear', included: true }, slack: { label: 'Slack', included: true } } })).toBe(100);
    expect(since({ ...held, projects: null }, {})).toBe(100);
  });

  it('starts again when a folder or an app is newly held back, or when it is not known', () => {
    expect(since(held, { projects: ['a', 'c'] })).toBe(900);
    expect(since(held, { projects: null })).toBe(900);
    expect(since(held, { apps: { linear: { label: 'Linear', included: false } } })).toBe(900);
    expect(since(held, { apps: {} })).toBe(900);
    expect(since(null, {})).toBe(900);
    expect(since({ ...held, heldSince: undefined }, {})).toBe(900);
  });

  it('starts again when cmem.ai says another folder is shared', () => {
    expect(withMemberships(held, [membership('team_1', true, ['a'])], 900).heldSince).toBe(100);
    expect(withMemberships(held, [membership('team_1', true, ['a', 'c'])], 900).heldSince).toBe(900);
  });
});

describe('how far back a backfill may go', () => {
  const DAY = 24 * 60 * 60_000;
  const shared = [membership('team_1', true, ['a', 'c'])];

  it('stays at nothing however long someone waits, until the choices are saved', () => {
    for (const apps of [saved({ projects: ['a'], heldSince: 1 }), saved({ projects: ['a', 'c'] })]) {
      for (const now of [10 * DAY, 20 * DAY]) {
        expect(backfillDays(apps, shared, 30, now)).toBe(0);
        expect(isCutoffSaved(apps, shared, now)).toBe(false);
      }
      const after = withMemberships(apps, shared, 20 * DAY);
      expect(isCutoffSaved(after, shared, 20 * DAY + 1)).toBe(true);
      expect(backfillDays(after, shared, 30, 21 * DAY)).toBe(1);
    }
  });

  it('allows immediate Day-1 backfill when zero apps are excluded', () => {
    const same = [membership('team_1', true, ['a'])];
    const noApps = saved({ projects: ['a'], apps: {} });
    const allIncluded = saved({ projects: ['a'], apps: { linear: { label: 'Linear', included: true } } });
    for (const apps of [noApps, allIncluded]) {
      expect(heldSince(null, apps, 10 * DAY)).toBeUndefined();
      expect(isCutoffSaved(apps, same, 10 * DAY)).toBe(true);
      expect(backfillDays(apps, same, 30, 10 * DAY)).toBe(30);
    }
  });

  it('copies nothing older when a folder starts being shared, since nobody was asked about its apps', () => {
    const allIncluded = saved({ projects: ['a'], apps: { linear: { label: 'Linear', included: true } } });
    for (const apps of [allIncluded, { ...allIncluded, heldSince: 5 * DAY }]) {
      expect(backfillDays(apps, shared, 30, 10 * DAY)).toBe(0);
      expect(isCutoffSaved(apps, shared, 10 * DAY)).toBe(false);
    }
  });

  it('copies nothing older when a second team appears after an app was left out', () => {
    const leftOut = saved({ projects: ['a'], apps: { slack: { label: 'Slack', included: false } } });
    const twoTeams = [membership('team_1', true, ['a']), membership('team_2', true, ['a'])];
    expect(backfillDays(leftOut, twoTeams, 30, 10 * DAY)).toBe(0);
    const followed = withMemberships(leftOut, twoTeams, 10 * DAY);
    expect(backfillDays(followed, twoTeams, 30, 10 * DAY)).toBe(0);
  });
});

describe('asking about a new app', () => {
  it('asks once per app and only in the folder where it was used', () => {
    writeTeamApps(saved(), file);
    const granola = { key: 'granola', label: 'Granola' };
    recordTeamAppAsk(granola, 'acme-web', file);
    recordTeamAppAsk(granola, 'acme-web', file);
    expect(takeTeamAppAsks('personal-site', file)).toEqual([]);
    expect(takeTeamAppAsks('acme-web/branch', file)).toEqual(['Granola']);
    expect(takeTeamAppAsks('acme-web', file)).toEqual([]);
    recordTeamAppAsk(granola, 'acme-web', file);
    expect(takeTeamAppAsks('acme-web', file)).toEqual([]);
  });

  it('does not ask about an app that was decided meanwhile', () => {
    writeTeamApps(saved(), file);
    recordTeamAppAsk({ key: 'granola', label: 'Granola' }, 'acme-web', file);
    const apps = readTeamApps(file)!;
    writeTeamApps({ ...apps, apps: { ...apps.apps, granola: { label: 'Granola', included: false } } }, file);
    expect(takeTeamAppAsks('acme-web', file)).toEqual([]);
  });

  it('writes nothing for someone who never saved a choice, and clears on leaving', () => {
    recordTeamAppAsk({ key: 'granola', label: 'Granola' }, 'acme-web', file);
    expect(existsSync(file)).toBe(false);
    writeTeamApps(saved(), file);
    expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(1);
    clearTeamApps(file);
    clearTeamApps(file);
    expect(existsSync(file)).toBe(false);
  });
});
