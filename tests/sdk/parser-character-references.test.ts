import { describe, expect, it } from 'bun:test';
import { parseAgentXml } from '../../src/sdk/parser.js';
import { ModeManager } from '../../src/services/domain/ModeManager.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { getObservationsByFilePath } from '../../src/services/sqlite/observations/get.js';

function observation(raw: string) {
  const manager = ModeManager.getInstance();
  const state = manager as unknown as { activeMode: unknown; activeModeId: unknown };
  const previousMode = state.activeMode;
  const previousModeId = state.activeModeId;
  try {
    manager.loadMode('code');
    const result = parseAgentXml(raw);
    if (!result.valid || result.observations.length !== 1) throw new Error('Expected one observation');
    return result.observations[0];
  } finally { state.activeMode = previousMode; state.activeModeId = previousModeId; }
}

describe('XML character references at the observer boundary', () => {
  it('decodes field and array values after extracting the XML markup', () => {
    const result = observation(`<observation><type>discovery</type>
      <title>Quotes &quot;double&quot; and &apos;single&apos;</title>
      <subtitle>A &amp; B</subtitle><narrative>x &lt; y &gt; z</narrative>
      <facts><fact>Literal &amp;lt;tag&amp;gt;</fact></facts>
      <files_read><file>src/A&amp;B.ts</file></files_read>
      <files_modified><file>src/&#x65E5;&#26412;.ts</file></files_modified>
    </observation>`);
    expect(result.title).toBe('Quotes "double" and \'single\'');
    expect(result.subtitle).toBe('A & B'); expect(result.narrative).toBe('x < y > z');
    expect(result.facts).toEqual(['Literal &lt;tag&gt;']);
    expect(result.files_read).toEqual(['src/A&B.ts']); expect(result.files_modified).toEqual(['src/日本.ts']);
  });
  it('restores the real file name used by native file context lookup', () => {
    const store = new SessionStore(':memory:');
    try {
      const sid = store.createSDKSession('content', 'project', 'prompt');
      store.ensureMemorySessionIdRegistered(sid, 'memory');
      const parsed = observation('<observation><type>discovery</type><title>A &amp; B</title><files_read><file>src/A&amp;B.ts</file></files_read></observation>');
      const saved = store.storeObservation('memory', 'project', parsed, 1).id;
      expect(getObservationsByFilePath(store.db, 'src/A&B.ts', { projects: ['project'] }).map(row => row.id)).toEqual([saved]);
    } finally { store.close(); }
  });
  it('preserves encoded edge whitespace in real file names', () => {
    const store = new SessionStore(':memory:');
    try {
      for (const [encoded, path] of [['src/edge.ts&#32;', 'src/edge.ts '], ['&#32;src/edge.ts', ' src/edge.ts'], ['src/inside&#32;space.ts', 'src/inside space.ts']]) {
        const sdkId = store.createSDKSession(encoded, 'project', 'prompt');
        store.ensureMemorySessionIdRegistered(sdkId, encoded);
        const parsed = observation(`<observation><type>discovery</type><title>File</title><files_read><file>  ${encoded}  </file></files_read></observation>`);
        expect(parsed.files_read).toEqual([path]);
        const saved = store.storeObservation(encoded, 'project', parsed, 1).id;
        expect(getObservationsByFilePath(store.db, path, { projects: ['project'] }).map(row => row.id)).toEqual([saved]);
      }
    } finally { store.close(); }
  });
  it('decodes summary fields and quoted skip reasons without double-decoding', () => {
    const summary = parseAgentXml('<summary><request>Ship &amp; verify &#x1F642;</request><learned>&lt;tag&gt; is text</learned></summary>');
    expect(summary.valid && summary.summary?.request).toBe('Ship & verify 🙂');
    expect(summary.valid && summary.summary?.learned).toBe('<tag> is text');
    const skip = parseAgentXml('<skip_summary reason="Already &quot;done&quot; &amp;lt;literal&amp;gt;"/>');
    expect(skip.valid && skip.summary?.skip_reason).toBe('Already "done" &lt;literal&gt;');
  });
  it('rejects summaries whose decoded content is only whitespace', () => {
    for (const field of ['request', 'investigated', 'learned', 'completed', 'next_steps']) {
      for (const whitespace of ['&#32;', '&#x20;', '&#9;&#10;&#13;', ' &#32;\n&#x20; ']) {
        const result = parseAgentXml(`<summary><${field}>${whitespace}</${field}></summary>`);
        expect(result.valid).toBe(false);
      }
    }
  });
  it('omits decoded whitespace-only array entries before native storage', () => {
    const store = new SessionStore(':memory:');
    try {
      const sid = store.createSDKSession('blank-array-content', 'project', 'prompt');
      store.ensureMemorySessionIdRegistered(sid, 'blank-array-memory');
      const parsed = observation(`<observation><type>discovery</type><title>Recorded a finding</title>
        <facts><fact>  </fact><fact>&#32;&#9;&#10;</fact><fact>Useful fact</fact></facts>
        <files_read><file>&#32;</file><file>src/edge.ts&#32;</file></files_read>
      </observation>`);
      store.storeObservation('blank-array-memory', 'project', parsed, 1);
      const row = store.db.query('SELECT facts, files_read FROM observations').get() as { facts: string; files_read: string };
      expect(JSON.parse(row.facts)).toEqual(['Useful fact']);
      expect(JSON.parse(row.files_read)).toEqual(['src/edge.ts ']);
    } finally { store.close(); }
  });

  it('preserves encoded whitespace around meaningful summary content', () => {
    const result = parseAgentXml('<summary><request>&#32;Fix the bug&#32;</request><learned>&#9;&#10;</learned></summary>');
    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.summary?.request).toBe(' Fix the bug ');
      expect(result.summary?.learned).toBeNull();
    }
  });
  it('decodes prose salvaged from tags outside the schema', () => {
    const drifted = observation('<observation><kind>bugfix</kind><detail>Return Promise&lt;User&gt; &amp; null</detail></observation>');
    expect(drifted.title).toBe('bugfix  Return Promise<User> & null');
  });
  it('decodes salvaged plain prose once, after its markup is removed', () => {
    const parsed = observation(`<observation>
      Escape &lt;br/&gt; in A &amp; B
      Literal &amp;lt;tag&amp;gt; stays escaped
    </observation>`);
    expect(parsed.title).toBe('Escape <br/> in A & B');
    expect(parsed.narrative).toBe('Literal &lt;tag&gt; stays escaped');
  });
  it('keeps a salvaged CDATA example literal, including its own tags', () => {
    const cdata = '<![CDATA[Return Promise<User> &amp; null]]>';
    expect(observation(`<observation><detail>A &amp; B ${cdata}</detail></observation>`).title).toBe(`A & B ${cdata}`);
  });
  it('does not salvage a block that holds only encoded whitespace', () => {
    expect(() => observation('<observation><detail>&#32;&#10;</detail></observation>')).toThrow('Expected one observation');
    expect(() => observation('<observation><detail><![CDATA[ \n ]]></detail></observation>')).toThrow('Expected one observation');
  });
  it('retains ordinary unescaped values and undeclared names as before', () => {
    const state = ModeManager.getInstance() as unknown as { activeMode: unknown; activeModeId: unknown };
    const previousMode = state.activeMode;
    const previousModeId = state.activeModeId;
    const parsed = observation('<observation><type>discovery</type><title>A & B &unknown;</title><facts><fact>Plain fact</fact></facts></observation>');
    expect(parsed.title).toBe('A & B &unknown;'); expect(parsed.facts).toEqual(['Plain fact']);
    expect(observation('<observation><type>discovery</type><title>&#0; &#x110000; &#xD800;</title></observation>').title).toBe('&#0; &#x110000; &#xD800;');
    expect(observation('<observation><type>discovery</type><title><![CDATA[&amp;]]></title></observation>').title).toBe('<![CDATA[&amp;]]>');
    expect(state.activeMode).toBe(previousMode);
    expect(state.activeModeId).toBe(previousModeId);
    expect(() => observation('invalid XML')).toThrow('Expected one observation');
    expect(state.activeMode).toBe(previousMode);
    expect(state.activeModeId).toBe(previousModeId);
  });
});
