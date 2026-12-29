import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// An agent once copied a limit nobody asked for into a plan. A reviewer saw it
// had no words of the user's behind it and kept it, and the code review passed
// because it checked the code against that plan. These skills close both gaps.
const skill = (name: string) =>
  readFileSync(join(import.meta.dir, '../../plugin/skills', name, 'SKILL.md'), 'utf8');

describe('every limit in planned work has a source', () => {
  it('make-plan carries the user\'s words and takes out a limit with no source', () => {
    const text = skill('make-plan');
    expect(text).toContain('Copy what the user asked for, word for word');
    expect(text).toContain('A limit with no source comes out of the plan.');
    expect(text).toContain('it doesn\'t become a question for the user');
  });

  it('do checks the code against the user\'s words, without the plan', () => {
    const check = skill('do').split('\n').find(line => line.includes('**Limits check**')) ?? '';
    expect(check).toContain('the user\'s words and the diff');
    expect(check).toContain('Leave the plan out');
    expect(check).toContain('A limit with no source comes out of the code, and out of the plan and its checklist too');
    expect(check).toContain('a limit the user set for one task or moment ends with it');
    // Verification runs on the code that is committed, so it follows the limits check.
    expect(skill('do').indexOf('**Limits check**')).toBeLessThan(skill('do').indexOf('**Run verification checklist**'));
  });

  // Two rules in our own CLAUDE.md files sat under an "owner" heading, both signed by an agent. The owner had asked
  // for one ("Let's put an instruction that..."). The other grew out of a yes to a single settings change.
  it('a rule in an instructions file is the user\'s only by their own words', () => {
    const text = skill('make-plan');
    expect(text).toContain('Their words decide it, not who typed the line');
    expect(text).toContain('A yes to one change is not a rule');
    expect(text).toContain('No signature proves nothing');
    // A prompt hit can't be opened by its own id; an observation from the same turn can.
    expect(text).toContain('call `get_transcript_segment` with its `observation_id`');
    // Unknown is shown as unknown: neither credited to the user nor thrown away.
    expect(text).toMatch(/\| Unknown \| .*It stays and still counts as a source\. Mark it "author unknown", and don't call it the user's \|/);
    // The user can agree to a rule an agent proposed, and hears about any that is left out.
    expect(text).toContain('A yes to "should I add this rule?" is one');
    expect(text).toContain('and any agent\'s rule it leaves out');
    expect(text).toContain('Leave the file as it is.');
    const check = skill('do').split('\n').find(line => line.includes('**Limits check**')) ?? '';
    expect(check).toContain('under "Whose a rule in an instructions file is"');
    expect(check).toContain('a rule whose author is unknown still counts as one');
  });

  it('a generated make-plan prompt quotes the user, so their limits survive the copy', () => {
    expect(skill('pathfinder')).toContain('Open with what the user asked for, quoted word for word');
    // One quote slot in each of the three design templates.
    expect(skill('design-is').split('What the user asked for (word for word').length - 1).toBe(3);
    expect(skill('design-is')).toContain('copy them from their own messages, never from the audit\'s summary');
  });

  it('handoff keeps the user\'s limits apart from the agent\'s', () => {
    const text = skill('handoff');
    expect(text).toContain('- [The user said: "their words" (about which task)]');
    expect(text).toContain('- [The agent chose: what and why, open to change]');
  });
});
