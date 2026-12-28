import { describe, expect, it } from 'bun:test';
import { isTempOrFixtureFolder } from '../../src/shared/team-sharing.js';

describe('isTempOrFixtureFolder', () => {
  it('flags scratch names and scratch names with a generated suffix', () => {
    for (const name of ['tmp', 'temp', 'acme/worktrees', 'repo/.claude/worktrees/fix', 'fixtures', 'tmp-fixture-123', 'temp_4821', 'tmp.Xy12abQz90', '/var/folders/x/T']) {
      expect([name, isTempOrFixtureFolder(name)]).toEqual([name, true]);
    }
  });

  it('leaves real projects that only start with such a word', () => {
    for (const name of ['temp-monitor', 'fixtures-api', 'acme/tmp-login', 'tmp.monitoring', 'template', 'worktree-manager', 'temp-v2']) {
      expect([name, isTempOrFixtureFolder(name)]).toEqual([name, false]);
    }
  });
});
