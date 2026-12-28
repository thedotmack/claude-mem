import { setSystemTime } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const skills = join(import.meta.dir, '../../plugin/skills');
export const post = 'https://x.com/Claude_Memory/status/123456789';
export const page = 'https://cmem.ai/me';
export const day = 86400000;
/** Both campaigns' dates are on. */
export const now = Date.parse('2027-01-02T17:00:00Z');

const roots: string[] = [];
let saved: Record<string, string | undefined> | null = null;
/** Puts the home, the clock and the environment back. Every file here runs it after each test. */
export function putBack() {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (saved) {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    saved = null;
  }
  setSystemTime();
}

/** A home, a data folder and a copy of both skills, with their launch files filled in. */
export function profile({ pageUrl = page as unknown, postUrl = post, panel = 'off' } = {}) {
  saved ??= { ...process.env };
  const home = mkdtempSync(join(tmpdir(), 'invite-test-'));
  roots.push(home);
  const root = join(home, '.claude-mem');
  mkdirSync(root);
  for (const name of ['2026', 'me']) cpSync(join(skills, name), join(home, 'skills', name), { recursive: true });
  const scripts = join(home, 'skills/2026/scripts');
  writeFileSync(join(scripts, 'launch.json'), JSON.stringify({ postUrl }));
  writeFileSync(join(home, 'skills/me/launch.json'), JSON.stringify({ pageUrl }));
  for (const key of ['CI', 'SSH_CONNECTION', 'SSH_TTY', 'CLAUDE_MEM_ANNOUNCEMENTS', 'CLAUDE_MEM_INTERNAL', 'CLAUDE_MEM_PERSONAL_AI_DIR', 'CMEM_REVIEW_NO_OPEN'])
    delete process.env[key];
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CLAUDE_MEM_DATA_DIR: root,
    TZ: Intl.DateTimeFormat().resolvedOptions().timeZone });
  if (panel) process.env.CLAUDE_MEM_WRAPPED_PANEL = panel;
  else delete process.env.CLAUDE_MEM_WRAPPED_PANEL;
  setSystemTime(now);
  const app = createRequire(import.meta.url)(join(scripts, 'announcement.cjs'));
  return { home, root, scripts, app, mine: app.personalAi };
}
