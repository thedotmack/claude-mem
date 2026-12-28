import { beforeEach, describe, expect, it } from 'bun:test';
import { readChoices, writeChoices } from '../../plugin/ui/personal-ai/core.mjs';
import { runMeCommand } from '../../src/npx-cli/commands/me.js';
import { PERSONAL_AI_MENU as menu } from '../../src/services/personal-ai/service.js';

let lines: string[], errors: string[], opened: string[], choices: string, asked: string[], painting: unknown[], missing: number, made: Record<string, unknown>;
/** Stands in for the worker, with choices.md in memory. */
let onPut: (() => void) | null;
const request = async (path: string, method: string, body?: any) => {
  asked.push(`${method} ${path}`);
  const ok = (value: Record<string, unknown>) => ({ status: 200, body: value });
  const rev = () => String(choices.length);
  if (path === 'start') return ok(made);
  if (path === 'state') return ok({ exists: true, choices: { text: choices }, missing, painting: painting.length > 1 ? painting.shift() : painting[0] ?? null });
  if (path === 'paint') return ok({ painting: { done: 0, total: missing } });
  if (path === 'sync') return ok(body.off ? { turnedOff: 0 } : { entries: 1, leftOut: ['a'] });
  if (path === 'file/choices' && method === 'GET') return ok({ text: choices, rev: rev() });
  onPut?.(); onPut = null;
  if (body.rev !== rev()) return { status: 409, body: { text: choices, rev: rev() } };
  choices = body.text;
  return ok({ rev: rev() });
};
let clock = 0;
const run = (args: string[], over = {}) => runMeCommand(args, {
  request, ready: async () => true, open: url => { opened.push(url); }, log: line => { lines.push(line); }, error: line => { errors.push(line); },
  dir: () => '/home/me/personal-ai', token: () => '', port: () => 4100, wait: async ms => { clock += ms; }, now: () => clock, ...over,
});
beforeEach(() => { lines = []; errors = []; opened = []; choices = ''; asked = []; painting = []; missing = 0; onPut = null; clock = 0; made = { ok: true, dir: '/home/me/personal-ai', made: ['me.md'], hidesPasswords: true }; });
const said = () => lines.join('\n');

describe('npx claude-mem me', () => {
  it('makes the folder, says what it changed, and opens the page', async () => {
    expect(await run([])).toBe(0);
    expect(said()).toContain('Made your folder: /home/me/personal-ai');
    expect(said()).toContain('Passwords are hidden');
    expect(opened).toEqual(['http://localhost:4100/me']);
  });

  it('says less the second time, and can stay closed', async () => {
    made = { ok: true, dir: '/d', made: [], hidesPasswords: true };
    expect(await run(['--no-open'])).toBe(0);
    expect(lines).toEqual(['Your folder: /d', 'Your page: http://localhost:4100/me']);
    expect(opened).toEqual([]);
  });

  it('owns up when password hiding did not turn on, and does not open a locked page', async () => {
    made = { ...made, hidesPasswords: false };
    await run(['start'], { token: () => 'secret-token' });
    expect(said()).toContain('Password hiding is off');
    expect(said()).not.toContain('secret-token');
    expect(opened).toEqual([]);
  });

  it('says when their plan paints pictures, and saves that choice', async () => {
    await run([]);
    expect(said()).not.toContain('cmem.ai');
    made = { ...made, planPaints: true };
    await run([]);
    expect(said()).toContain('Your cmem.ai plan paints story pictures');
    for (const words of ['Pictures: painted by Claude-Mem', 'pictures: claude-mem', 'pictures: cmem']) {
      lines = []; choices = '';
      expect(await run(['answer', words])).toBe(0);
      expect(readChoices(choices, menu).pictures).toBe('cmem');
      expect(said()).toContain('Pictures: painted by Claude-Mem.');
      expect(said()).not.toContain('don’t see one');
    }
    lines = []; asked = [];
    expect(await run(['paint', '--yes'])).toBe(0);
    expect(lines).toEqual(['Those paint themselves as your page shows them.']);
    expect(asked).toEqual(['GET state']);
    lines = []; made = { ...made, planPaints: false };
    await run(['answer', 'Pictures: painted by Claude-Mem']);
    expect(said()).toContain('isn’t painting for this account, so matching photos fill in');
  });

  it('prints the folder without the worker', async () => {
    expect(await run(['where'], { ready: async () => false })).toBe(0);
    expect(lines).toEqual(['/home/me/personal-ai']);
    expect(asked).toEqual([]);
  });

  it('hides the invitation without the worker', async () => {
    expect(await run(['hide'], { ready: async () => false, hide: () => true })).toBe(0);
    expect(lines).toEqual(['The invitation won’t show again. Type /me whenever you want to open yours.']);
    expect(await run(['hide'], { hide: () => false })).toBe(1);
    expect(errors).toEqual(['That couldn’t be saved. Run npx claude-mem me hide again.']);
    expect(asked).toEqual([]);
  });

  it('explains a worker that is missing, older, or says no', async () => {
    expect(await run([], { ready: async () => false })).toBe(1);
    expect(errors.at(-1)).toContain('doctor');
    expect(await run(['sync'], { request: async () => ({ status: 404, body: { error: 'NotFound' } }) })).toBe(1);
    expect(errors.at(-1)).toContain('npx claude-mem update');
    expect(await run(['sync'], { request: async () => ({ status: 404, body: { error: 'There is no personal AI folder yet. Run npx claude-mem me start.' } }) })).toBe(1);
    expect(errors.at(-1)).toStartWith('There is no personal AI folder yet');
    expect(await run(['sing'])).toBe(1);
  });
});

describe('me answer', () => {
  it('writes every part down and prints one receipt', async () => {
    expect(await run(['answer', 'everyday, no family, never money'])).toBe(0);
    const now = readChoices(choices, menu);
    expect(Object.keys(now.parts)).toHaveLength(35);
    expect(now.parts).toMatchObject({ 'Food and drink': 'yes', Family: 'not now', Money: 'never', Health: 'not now' });
    expect(lines[0]).toStartWith('Got it. I can see 13 of 35.');
    expect(now.pictures).toBeNull();
  });

  it('takes where to look and the pictures too, on their own or together', async () => {
    await run(['answer', 'everyday, matching photos, where: email and old chats']);
    expect(readChoices(choices, menu)).toMatchObject({ places: { Email: 'yes', 'Old chats': 'yes', 'Photos and old drives': 'not now' }, pictures: 'photos' });
    expect(said()).toContain('Where I can look: email, old chats.');
    const parts = readChoices(choices, menu).parts;
    await run(['answer', 'pictures: my ChatGPT']);
    expect(readChoices(choices, menu)).toMatchObject({ parts, pictures: 'chatgpt', places: { Email: 'yes' } });
  });

  it('keeps earlier answers it was not asked about', async () => {
    choices = writeChoices('', menu, { parts: { Faith: 'yes', Money: 'never' } });
    await run(['answer', 'love is fine']);
    expect(readChoices(choices, menu).parts).toMatchObject({ Faith: 'yes', Money: 'never', Love: 'yes' });
  });

  it('shows the private list once when they open everything', async () => {
    await run(['answer', 'everything']);
    expect(said()).toContain('The private side opens only by name. Still closed: health, mind and mood');
    expect(readChoices(choices, menu).parts.Health).toBe('not now');
  });

  it('changes nothing for words it does not know, and says which', async () => {
    expect(await run(['answer', 'blorp'])).toBe(1);
    expect(said()).toContain('blorp');
    expect(asked).toEqual([]);
    expect(await run(['answer'])).toBe(1);
  });

  it('puts the same answer on the newer file when the page saved meanwhile', async () => {
    onPut = () => { choices = writeChoices('', menu, { parts: { Politics: 'never' } }); };
    expect(await run(['answer', 'just food'])).toBe(0);
    expect(readChoices(choices, menu).parts).toMatchObject({ 'Food and drink': 'yes' });
    expect(asked.filter(line => line.startsWith('PUT'))).toHaveLength(2);
  });
});

describe('me paint', () => {
  beforeEach(() => { choices = writeChoices('', menu, { pictures: 'chatgpt' }); missing = 3; });

  it('says how many and whose plan, and waits for --yes', async () => {
    expect(await run(['paint'])).toBe(0);
    expect(said()).toContain('3 pictures are missing. Painting uses your ChatGPT plan.');
    expect(asked).not.toContain('POST paint');
  });

  it('paints on --yes and says how it ended', async () => {
    painting = [null, { done: 1, total: 3 }, { done: 3, total: 3 }];
    expect(await run(['paint', '--yes'])).toBe(0);
    expect(asked).toContain('POST paint');
    expect(lines.at(-1)).toBe('Painted 3 of 3.');
    painting = [null, { done: 1, total: 3, error: 'Your ChatGPT plan has reached its limit for now. Try again later.' }];
    expect(await run(['paint', '--yes'])).toBe(1);
    expect(errors.at(-1)).toStartWith('Painted 1 of 3, then it stopped. Your ChatGPT plan');
  });

  it('does not stay forever, and never starts a second run', async () => {
    painting = [{ done: 1, total: 3 }];
    expect(await run(['paint'])).toBe(0);
    expect(asked).not.toContain('POST paint');
    expect(lines.at(-1)).toContain('Painted 1 of 3 so far');
  });

  it('refuses when they never chose to paint', async () => {
    choices = '';
    expect(await run(['paint', '--yes'])).toBe(1);
    expect(asked).toEqual(['GET state']);
  });
});
