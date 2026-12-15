import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { logger } from '../../src/utils/logger.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { parseAgentXml } from '../../src/sdk/parser.js';

/** #1468: a GStack session's observations keep their GStack types. */

const xml = `<observation>
  <type>shipped</type>
  <title>Released v2 of onboarding</title>
  <subtitle>Shipped after QA passed</subtitle>
  <facts><fact>v2 is live</fact></facts>
  <narrative>The new onboarding flow shipped.</narrative>
  <concepts><concept>milestone</concept></concepts>
  <files_read></files_read>
  <files_modified></files_modified>
</observation>`;

let spies: ReturnType<typeof spyOn>[] = [];

beforeAll(() => {
  ModeManager.getInstance().loadMode('code');
});

beforeEach(() => {
  spies = (['info', 'debug', 'warn', 'error'] as const).map(level => spyOn(logger, level).mockImplementation(() => {}));
});

afterEach(() => {
  spies.forEach(spy => spy.mockRestore());
});

function firstType(result: ReturnType<typeof parseAgentXml>): string | undefined {
  return (result as { observations?: Array<{ type: string }> }).observations?.[0]?.type;
}

describe('parseAgentXml with a session mode', () => {
  const invalidTypeErrors = () => spies[3].mock.calls.filter(args => String(args[1]).includes('Invalid observation type'));

  it("accepts a type the session's mode declares", () => {
    const gstack = ModeManager.getInstance().resolveMode('code--gstack');
    expect(firstType(parseAgentXml(xml, 'gstack-session', { mode: gstack }))).toBe('shipped');
    expect(invalidTypeErrors()).toHaveLength(0);
  });

  it('still takes the mode itself as the third argument (the earlier form)', () => {
    const gstack = ModeManager.getInstance().resolveMode('code--gstack');
    expect(firstType(parseAgentXml(xml, 'gstack-session', gstack))).toBe('shipped');
    expect(invalidTypeErrors()).toHaveLength(0);
  });

  it('flags the same type as invalid under the global code mode', () => {
    parseAgentXml(xml, 'code-session');
    expect(invalidTypeErrors()).toHaveLength(1);
  });
});
