import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { join, resolve } from 'path';
import { WIRE_GATEWAY_DIR } from '../../src/shared/paths.js';
import { HookSpool } from '../../src/shared/hook-spool.js';
import { findSecretSpans, isSecretFieldName, scrubSecretsToKindMarkers } from '../../src/utils/redaction.js';
import { stripMemoryTags } from '../../src/utils/tag-stripping.js';
import { scrubWireText, scrubWireSpoolPayload } from '../../src/services/wire-gateway/privacy/secret-scrub.js';
import { OutboundRedactionPlaceholders } from '../../src/services/wire-gateway/privacy/outbound-redaction.js';
import {
  FileWireRecordingConsent,
  clearWireRecordings,
  readWireRecordingConsentFile,
  setWireRecordingConsent,
} from '../../src/services/wire-gateway/privacy/recording-consent.js';
import {
  WireTurnRecorder,
  recordedSessionFolderName,
  type WireGatewayTurn,
  type WireRecordingConsent,
} from '../../src/services/wire-gateway/capture/turn-recorder.js';
import { createHookSpoolCaptureEventSink } from '../../src/services/wire-gateway/capture/capture-event-sink.js';
import { loadWireGatewayConfig } from '../../src/services/wire-gateway/config.js';
import { runWireClearCli, runWireConsentCli } from '../../src/services/wire-gateway/WireGatewayService.js';

const testRoot = join(WIRE_GATEWAY_DIR, 'privacy-scrub-and-consent-test');
const consentFilePath = join(testRoot, 'consent.json');
const recordingsDirectory = join(testRoot, 'recordings');

const anthropicKey = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl';

beforeEach(() => rmSync(testRoot, { recursive: true, force: true }));
afterEach(() => rmSync(testRoot, { recursive: true, force: true }));

function turnWith(input: string, output: string): WireGatewayTurn {
  return {
    agent: 'codex',
    session: 'thread-1',
    time: new Date().toISOString(),
    model: 'gpt-6',
    status: 200,
    input: [{ role: 'user', kind: 'text', text: input }, { role: 'assistant', kind: 'tool_use', name: 'shell', text: `{"cmd":"curl","api_key":"plainvalue","note":"${anthropicKey}"}` }],
    output: [{ role: 'assistant', kind: 'text', text: output }],
    routeId: 'codex',
    kind: 'turn',
  };
}

function filesUnder(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name));
}

describe('secret detectors and the on-disk scrub (magpie TestScrub)', () => {
  it('finds each kind: API_KEY, TOKEN, PRIVATE_KEY, PASSWORD, SECRET', () => {
    const kindsIn = (text: string) => findSecretSpans(text).map(span => span.kind);
    expect(kindsIn(`key ${anthropicKey}`)).toEqual(['API_KEY']);
    expect(kindsIn(`gh ghp_0123456789abcdefghijABCDEFGHIJ0123 aws AKIAIOSFODNN7EXAMPLE`)).toEqual(['API_KEY', 'API_KEY']);
    expect(kindsIn(`jwt ${jwt}`)).toEqual(['TOKEN']);
    expect(kindsIn('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\n-----END OPENSSH PRIVATE KEY-----')).toEqual(['PRIVATE_KEY']);
    expect(kindsIn('postgres://app:s3cretPass@db.internal/app')).toEqual(['PASSWORD']);
    expect(kindsIn('DB_PASSWORD=hunter2abc1')).toEqual(['SECRET']);
    expect(kindsIn('"clientSecret": "abc123def456"')).toEqual(['SECRET']);
    expect(kindsIn('"key": "oc0sk0abcdef0123456789"')).toEqual(['SECRET']);
    expect(kindsIn('the tokenizer splits words; max_tokens=4096; password = getPassword()')).toEqual([]);
  });

  it('redacts empty-username URL passwords and passwords containing @ without over-matching', () => {
    const cases: Array<[string, string]> = [
      ['redis://:hunter2pass@localhost:6379/0', 'redis://:[REDACTED:PASSWORD]@localhost:6379/0'],
      ['rediss://:mySecretToken99@cache.internal:6380/0', 'rediss://:[REDACTED:PASSWORD]@cache.internal:6380/0'],
      ['postgres://app:p@ss@w0rd@db.internal:5432/prod', 'postgres://app:[REDACTED:PASSWORD]@db.internal:5432/prod'],
      ['postgres://app:@secret123@db.internal:5432/prod', 'postgres://app:[REDACTED:PASSWORD]@db.internal:5432/prod'],
      ['postgres://app:abc@secret123@db.internal:5432/prod', 'postgres://app:[REDACTED:PASSWORD]@db.internal:5432/prod'],
      ['postgres://app:my\\secret123@db.internal/prod', 'postgres://app:[REDACTED:PASSWORD]@db.internal/prod'],
      ['http://CORP\\alice:hunter2pass@proxy.corp.local:8080', 'http://CORP\\alice:[REDACTED:PASSWORD]@proxy.corp.local:8080'],
      ['postgres://app:pa\\ss@w0rd@db.internal/prod', 'postgres://app:[REDACTED:PASSWORD]@db.internal/prod'],
      ['https://app:hunter2pass@example.com?email=me@example.com', 'https://app:[REDACTED:PASSWORD]@example.com?email=me@example.com'],
      ['https://app:hunter2pass@example.com#section@2', 'https://app:[REDACTED:PASSWORD]@example.com#section@2'],
      ['"redis://:hunter2pass@cache\\nme@example.com"', '"redis://:[REDACTED:PASSWORD]@cache\\nme@example.com"'],
      ['db=postgres://app:hunter2pass@db.internal:5432,owner=alice@company.com', 'db=postgres://app:[REDACTED:PASSWORD]@db.internal:5432,owner=alice@company.com'],
      ['`postgres://u:pass123@db:5432`,`admin@example.com`', '`postgres://u:[REDACTED:PASSWORD]@db:5432`,`admin@example.com`'],
      ['[postgres://u:pass123@db:5432](mailto:admin@example.com)', '[postgres://u:[REDACTED:PASSWORD]@db:5432](mailto:admin@example.com)'],
      ['https://example.com:8080,redis://:hunter2pass@localhost:6379/0', 'https://example.com:8080,redis://:[REDACTED:PASSWORD]@localhost:6379/0'],
    ];
    for (const [input, expected] of cases) expect(scrubSecretsToKindMarkers(input)).toBe(expected);

    for (const unchanged of [
      'https://example.com:8080/path',
      'http://localhost:3000/@scope/pkg',
      'https://user@example.com/repo.git',
      'https://user@example.com:8080/path',
      'https://user@example.com:8080,me@example.com',
      'postgres://app:${DB_PASS}@db/prod',
      'postgres://app:ab@db/prod',
    ]) {
      expect(scrubSecretsToKindMarkers(unchanged)).toBe(unchanged);
    }
  });

  it('finds a secret next to, around or inside terminal color codes, and keeps the codes outside it', () => {
    const ghToken = 'ghp_0123456789abcdefghijABCDEFGHIJ0123';
    const cases: Array<[string, string]> = [
      [`key \x1b[32m${ghToken} end`, 'key \x1b[32m[REDACTED:API_KEY] end'],
      [`key ${ghToken}\x1b[0m end`, 'key [REDACTED:API_KEY]\x1b[0m end'],
      [`\x1b[32m${anthropicKey}\x1b[0m`, '\x1b[32m[REDACTED:API_KEY]\x1b[0m'],
      [`\x1b[32m${jwt}\x1b[0m`, '\x1b[32m[REDACTED:TOKEN]\x1b[0m'],
      ['\x1b[32m+AWS=\x1b[32mAKIAIOSFODNN7EXAMPLE\x1b[m', '\x1b[32m+AWS=\x1b[32m[REDACTED:API_KEY]\x1b[m'],
      [`\x1b[01;31m\x1b[Kghp_\x1b[m\x1b[K${ghToken.slice(4)} end`, '\x1b[01;31m\x1b[K[REDACTED:API_KEY] end'],
      ['DB_PASSWORD=\x1b[32mhunter2abc1\x1b[0m', 'DB_PASSWORD=\x1b[32m[REDACTED:SECRET]\x1b[0m'],
      ['DB_\x1b[01;31m\x1b[KPASS\x1b[m\x1b[KWORD=hunter2abc1', 'DB_\x1b[01;31m\x1b[KPASS\x1b[m\x1b[KWORD=[REDACTED:SECRET]'],
      ['\x1b[36mDB_PASSWORD\x1b[0m\x1b[90m=\x1b[0mhunter2\x1b[Kabc1', '\x1b[36mDB_PASSWORD\x1b[0m\x1b[90m=\x1b[0m[REDACTED:SECRET]'],
      ['\x1b[34mkey\x1b[0m: \x1b[32moc0sk0abcdef0123456789\x1b[0m', '\x1b[34mkey\x1b[0m: \x1b[32m[REDACTED:SECRET]\x1b[0m'],
      ['postgres://\x1b[33mapp\x1b[0m:s3cret\x1b[KPass@db/app', 'postgres://\x1b[33mapp\x1b[0m:[REDACTED:PASSWORD]@db/app'],
      ['-----BEGIN \x1b[31mRSA\x1b[m PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\x1b[m', '[REDACTED:PRIVATE_KEY]\x1b[m'],
      [`\x1b[32m${ghToken}\x1b[0m \x1b[32m${jwt}\x1b[0m`, '\x1b[32m[REDACTED:API_KEY]\x1b[0m \x1b[32m[REDACTED:TOKEN]\x1b[0m'],
      // Read without the code, the key runs on into the BEGIN line: the two findings overlap, and both go.
      [`${anthropicKey}\x1b[0m-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----`, '[REDACTED:API_KEY]'],
      // Only the codes stand between two keys: they go as one, so no part of either is left.
      [`\x1b[32m${ghToken}\x1b[0m\x1b[32mAKIAIOSFODNN7EXAMPLE\x1b[0m`, '\x1b[32m[REDACTED:API_KEY]\x1b[0m'],
    ];
    const escaped = (text: string) => JSON.stringify(text).slice(1, -1);
    for (const [input, expected] of cases) {
      expect(scrubSecretsToKindMarkers(input)).toBe(expected);
      expect(scrubSecretsToKindMarkers(escaped(input))).toBe(escaped(expected));
      expect(scrubSecretsToKindMarkers(escaped(escaped(input)))).toBe(escaped(escaped(expected)));
    }
    const unchanged = '\x1b[35msrc/a.ts\x1b[m:4: \x1b[01;31mtoken\x1b[m count, \x1b[32mpassword\x1b[m = getPassword()';
    expect(scrubSecretsToKindMarkers(unchanged)).toBe(unchanged);
  });

  it('masks and restores empty-username and @-containing URL passwords in request bodies', () => {
    const placeholders = new OutboundRedactionPlaceholders({ keyFilePath: join(testRoot, 'redact.key') });
    const body = JSON.stringify({
      messages: [{
        role: 'user',
        content: 'connect redis://:hunter2pass@localhost:6379/0 and postgres://app:p@ss@w0rd@db.internal:5432/prod',
      }],
    });
    const masked = placeholders.maskRequestBody(new TextEncoder().encode(body));
    const maskedText = new TextDecoder().decode(masked.bytes);
    expect(masked.changed).toBe(true);
    expect(masked.maskedCount).toBe(2);
    for (const leaked of ['hunter2pass', 'p@ss@w0rd', 'w0rd']) expect(maskedText).not.toContain(leaked);
    for (const kept of ['redis://:', '@localhost:6379/0', 'postgres://app:', '@db.internal:5432/prod']) {
      expect(maskedText).toContain(kept);
    }
    expect(maskedText.match(/\{\{PASSWORD_[a-z2-7]{8}\}\}/g)).toHaveLength(2);
    expect(placeholders.restoreJsonText(maskedText)).toBe(body);

    const turn1 = placeholders.maskText('db=postgres://app:secretPass99@db.internal:5432,owner=alice@company.com');
    const placeholder = turn1.text.match(/\{\{PASSWORD_[a-z2-7]{8}\}\}/)?.[0];
    expect(placeholder).toBeDefined();
    expect(turn1.text).toBe(`db=postgres://app:${placeholder}@db.internal:5432,owner=alice@company.com`);
    expect(placeholders.maskText('Retry with secretPass99').text).toBe(`Retry with ${placeholder}`);
  });

  it('stays fast on long runs that only start like a secret', () => {
    const longRun = `${'a'.repeat(200_000)}://${'b'.repeat(200_000)} ${'password'.repeat(20_000)}`;
    const startedAt = performance.now();
    findSecretSpans(longRun);
    expect(performance.now() - startedAt).toBeLessThan(2_000);
  });

  it('names secret fields, but not token counts', () => {
    for (const name of ['Authorization', 'x-api-key', 'Cookie', 'Set-Cookie', 'access_token', 'client_secret', 'X-Session-Token', 'key', 'DB_PASSWORD']) {
      expect({ name, secret: isSecretFieldName(name) }).toEqual({ name, secret: true });
    }
    for (const name of ['max_tokens', 'input_tokens', 'token_count', 'content', 'keyboard', 'sort_key']) {
      expect({ name, secret: isSecretFieldName(name) }).toEqual({ name, secret: false });
    }
  });

  it('scrubs a JSON body string by string, a secret-named field whole, and keeps data: values', () => {
    const body = `{"model":"m","max_tokens":100,"api_key":"plain-but-named","nested":{"access_token":"x","client_secret":"y"},`
      + `"messages":[{"role":"user","content":"my key is ${anthropicKey} and token ${jwt}"}],`
      + `"image":"data:image/png;base64,QUtJQUlPU0ZPRE5ON0VYQU1QTEU="}`;
    const scrubbed = scrubWireText(body);
    for (const secret of [anthropicKey, jwt, 'plain-but-named', '"x"', '"y"']) expect(scrubbed).not.toContain(secret);
    for (const kept of ['"max_tokens":100', '"model":"m"', '"api_key":"[REDACTED]"', '[REDACTED:API_KEY]', '[REDACTED:TOKEN]', 'data:image/png;base64,QUtJQUlPU0ZPRE5ON0VYQU1QTEU=']) {
      expect(scrubbed).toContain(kept);
    }
    expect(scrubbed).not.toContain('{{');
  });

  it('scrubs a stream line by line, and a cut body as text', () => {
    const stream = `event: message_start\ndata: {"type":"x","text":"${anthropicKey}","refresh_token":"r"}\n\ndata: [DONE]\n`;
    const scrubbedStream = scrubWireText(stream);
    expect(scrubbedStream).not.toContain(anthropicKey);
    expect(scrubbedStream).not.toContain('"r"');
    expect(scrubbedStream).toContain('event: message_start\n');
    expect(scrubbedStream).toContain('data: [DONE]\n');
    const cut = `{"messages":[{"content":"${anthropicKey}", "password": "hunter2hunter2`;
    const scrubbedCut = scrubWireText(cut);
    expect(scrubbedCut).not.toContain(anthropicKey);
    expect(scrubbedCut).not.toContain('hunter2hunter2');
    expect(scrubSecretsToKindMarkers('nothing here')).toBe('nothing here');
  });

  it('writes nothing a <private> block held, and leaves an entirely private prompt recognizable', () => {
    const prompt = scrubWireSpoolPayload('session_init', { contentSessionId: 's1', platformSource: 'codex', prompt: '<private>the merger closes Friday</private>' }).prompt!;
    expect(prompt).not.toContain('merger');
    expect(stripMemoryTags(prompt)).toBe('');
    expect(prompt).toContain('<private>');
    const mixed = scrubWireSpoolPayload('session_init', { contentSessionId: 's1', platformSource: 'codex', prompt: 'fix the form <private>for Jo</private> today' }).prompt!;
    expect(stripMemoryTags(mixed)).toBe('fix the form  today');
    const observation = scrubWireSpoolPayload('observation', {
      contentSessionId: 's1', platformSource: 'codex', toolName: 'write', cwd: '/repo',
      toolInput: { lines: ['a <private>secret plan</private>'] }, toolResponse: 'ok <private>secret plan</private>',
    });
    expect(JSON.stringify(observation)).not.toContain('secret plan');
  });

  it.each(['<PRIVATE>secret plan</PRIVATE>', '<Private>secret plan</Private>', '<PRIVATE>secret plan</private>'])('writes nothing a private block held, with its tag in any case: %s', block => {
    const base = { contentSessionId: 's1', platformSource: 'codex' };
    const prompt = scrubWireSpoolPayload('session_init', { ...base, prompt: block }).prompt!;
    expect(prompt).not.toContain('secret plan');
    expect(prompt).toContain('<private>');
    const observation = scrubWireSpoolPayload('observation', { ...base, toolName: 'write', cwd: '/repo', toolInput: { lines: [`a ${block}`] }, toolResponse: `ok ${block}` });
    expect(JSON.stringify(observation)).not.toContain('secret plan');
    const summarize = scrubWireSpoolPayload('summarize', { ...base, lastAssistantMessage: `ok ${block}` });
    expect(summarize.lastAssistantMessage).not.toContain('secret plan');
  });

  it('scrubs spooled capture events: prompt, tool input and response, last assistant message', async () => {
    const spool = new HookSpool(join(testRoot, 'hook-spool'));
    const sink = createHookSpoolCaptureEventSink({ spool, nudgeWorker: () => undefined });
    sink.emit('session_init', { contentSessionId: 's1', platformSource: 'codex', prompt: `deploy with ${anthropicKey}` });
    sink.emit('observation', {
      contentSessionId: 's1', platformSource: 'codex', toolName: 'shell', toolUseId: 'call_1',
      toolInput: { cmd: `export OPENAI_API_KEY=sk-proj-abcdEFGH1234ijklMNOP5678qrst`, password: 'short' },
      toolResponse: `token ${jwt}`,
    });
    sink.emit('summarize', { contentSessionId: 's1', platformSource: 'codex', lastAssistantMessage: 'DB_PASSWORD=hunter2abc1 set' });
    const spooledText = JSON.stringify(await spool.entries());
    for (const secret of [anthropicKey, 'sk-proj-abcdEFGH1234ijklMNOP5678qrst', jwt, 'hunter2abc1', '"short"']) expect(spooledText).not.toContain(secret);
    expect(spooledText).toContain('[REDACTED:API_KEY]');
    expect(spooledText).toContain('[REDACTED:TOKEN]');
    expect(spooledText).toContain('[REDACTED:SECRET]');
    expect(spooledText).toContain('"password":"[REDACTED]"');
    expect(spooledText).toContain('"toolUseId":"call_1"');
    // The payload handed in is never changed in place.
    const payload = { contentSessionId: 's1', platformSource: 'codex', prompt: anthropicKey };
    scrubWireSpoolPayload('session_init', payload);
    expect(payload.prompt).toBe(anthropicKey);
  });

  it('writes recorded turns scrubbed, never with a placeholder', () => {
    setWireRecordingConsent(true, consentFilePath);
    const recorder = new WireTurnRecorder({
      consent: new FileWireRecordingConsent({ recordingForcedOff: false, consentFilePath }),
      retentionDays: 7, recordingsDirectory, cleanupIntervalMs: 0,
    });
    try {
      const turn = turnWith(`here is ${anthropicKey} and {{API_KEY_abcdefgh}}`, `stored ${jwt}`);
      expect(recorder.save(turn, recorder.consent.recordingGeneration())).toBe('saved');
      const [turnsFile] = filesUnder(recordingsDirectory);
      const written = readFileSync(turnsFile, 'utf8');
      for (const secret of [anthropicKey, jwt, 'plainvalue']) expect(written).not.toContain(secret);
      expect(written).toContain('[REDACTED:API_KEY]');
      expect(written).toContain('[REDACTED:TOKEN]');
      expect(written).toContain('\\"api_key\\":\\"[REDACTED]\\"');
    } finally {
      recorder.dispose();
    }
  });
});

describe('recording consent', () => {
  it('is off with no decision, and an env value cannot turn it on', () => {
    const consent = new FileWireRecordingConsent({ recordingForcedOff: false, consentFilePath });
    expect(consent.isRecordingOn()).toBe(false);

    const settingsPath = join(testRoot, 'settings.json');
    mkdirSync(testRoot, { recursive: true });
    writeFileSync(settingsPath, '{}');
    const previous = process.env.CLAUDE_MEM_WIRE_GATEWAY_RECORDING;
    try {
      process.env.CLAUDE_MEM_WIRE_GATEWAY_RECORDING = 'true';
      expect(loadWireGatewayConfig(settingsPath).recordingForcedOff).toBe(false);
      expect(consent.isRecordingOn()).toBe(false);
      process.env.CLAUDE_MEM_WIRE_GATEWAY_RECORDING = 'false';
      const forcedOff = loadWireGatewayConfig(settingsPath).recordingForcedOff;
      expect(forcedOff).toBe(true);
      setWireRecordingConsent(true, consentFilePath);
      expect(new FileWireRecordingConsent({ recordingForcedOff: forcedOff, consentFilePath }).isRecordingOn()).toBe(false);
      expect(consent.isRecordingOn()).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_MEM_WIRE_GATEWAY_RECORDING;
      else process.env.CLAUDE_MEM_WIRE_GATEWAY_RECORDING = previous;
    }
  });

  it('treats an unreadable consent file as off', () => {
    mkdirSync(testRoot, { recursive: true });
    writeFileSync(consentFilePath, '{"recording":"yes"}');
    expect(new FileWireRecordingConsent({ recordingForcedOff: false, consentFilePath }).isRecordingOn()).toBe(false);
    expect(() => readWireRecordingConsentFile(consentFilePath)).toThrow();
  });

  it('refuses to turn recording on without a terminal', () => {
    const lines: string[] = [];
    const exitCode = runWireConsentCli(['--record'], {
      stdinIsTerminal: false, config: { retentionDays: 7, recordingForcedOff: false }, consentFilePath, recordingsDirectory,
      writeLine: line => lines.push(line), writeErrorLine: line => lines.push(line),
    });
    expect(exitCode).toBe(1);
    expect(lines.join('\n')).toContain('needs an interactive terminal');
    expect(existsSync(consentFilePath)).toBe(false);
  });

  it('refuses a non-terminal enable through the real command too (stdin piped)', async () => {
    const childDataDir = join(testRoot, 'child-data');
    const scriptPath = resolve(import.meta.dir, '../../src/services/wire-gateway/WireGatewayService.ts');
    const child = Bun.spawn([process.execPath, scriptPath, 'consent', '--record'], {
      env: { ...process.env, CLAUDE_MEM_DATA_DIR: childDataDir },
      stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
    });
    child.stdin.end();
    expect(await child.exited).toBe(1);
    expect(await new Response(child.stderr).text()).toContain('needs an interactive terminal');
    expect(existsSync(join(childDataDir, 'wire-gateway', 'consent.json'))).toBe(false);
  });

  it('turns on at a terminal after saying what is kept, where and for how long; --off turns it off', () => {
    const lines: string[] = [];
    const options = {
      stdinIsTerminal: true, config: { retentionDays: 7, recordingForcedOff: false }, consentFilePath, recordingsDirectory, writeLine: (line: string) => lines.push(line),
    };
    expect(runWireConsentCli(['--record'], options)).toBe(0);
    const said = lines.join('\n');
    expect(said).toContain('on this computer only');
    expect(said).toContain(recordingsDirectory);
    expect(said).toContain('7 days');
    expect(said).toContain('256 MiB');
    const on = readWireRecordingConsentFile(consentFilePath)!;
    expect(on.recording).toBe(true);
    expect(runWireConsentCli(['--off'], options)).toBe(0);
    const off = readWireRecordingConsentFile(consentFilePath)!;
    expect(off.recording).toBe(false);
    expect(off.generation).toBeGreaterThan(on.generation);
  });

  it('clear deletes the store and blocks in-flight saves, and says memories stay', () => {
    setWireRecordingConsent(true, consentFilePath);
    const consent = new FileWireRecordingConsent({ recordingForcedOff: false, consentFilePath });
    const recorder = new WireTurnRecorder({ consent, retentionDays: 7, recordingsDirectory, cleanupIntervalMs: 0 });
    try {
      expect(recorder.save(turnWith('first', 'one'), recorder.consent.recordingGeneration())).toBe('saved');
      expect(filesUnder(recordingsDirectory)).toHaveLength(1);
      const inFlightGeneration = recorder.consent.recordingGeneration();
      const lines: string[] = [];
      expect(runWireClearCli({ consentFilePath, recordingsDirectory, writeLine: line => lines.push(line) })).toBe(0);
      expect(lines.join('\n')).toContain('Memories that capture already created stay');
      expect(existsSync(recordingsDirectory)).toBe(false);
      expect(recorder.save(turnWith('in flight', 'two'), inFlightGeneration)).toBe('generation_changed');
      expect(filesUnder(recordingsDirectory)).toHaveLength(0);
      // Recording itself stays on: a request that starts after the clear is kept.
      expect(recorder.save(turnWith('after', 'three'), recorder.consent.recordingGeneration())).toBe('saved');
    } finally {
      recorder.dispose();
    }
  });

  it('takes a line back out when a clear lands between the check and the write', () => {
    let generationReads = 0;
    const racingConsent: WireRecordingConsent = {
      isRecordingOn: () => true,
      // The two checks before the write see generation 1; the clear lands, and the check after it sees 2.
      recordingGeneration: () => (++generationReads <= 2 ? 1 : 2),
    };
    const recorder = new WireTurnRecorder({ consent: racingConsent, retentionDays: 7, recordingsDirectory, cleanupIntervalMs: 0 });
    try {
      const turn = turnWith('raced', 'reply');
      expect(recorder.save(turn, 1)).toBe('generation_changed');
      const sessionFolder = join(recordingsDirectory, turn.time.slice(0, 10), recordedSessionFolderName(turn.agent, turn.session));
      expect(existsSync(join(sessionFolder, 'turns.jsonl'))).toBe(false);
    } finally {
      recorder.dispose();
    }
  });

  it('clear keeps the decision and bumps the generation', () => {
    const before = setWireRecordingConsent(true, consentFilePath);
    const after = clearWireRecordings({ consentFilePath, recordingsDirectory });
    expect(after.recording).toBe(true);
    expect(after.generation).toBe(before.generation + 1);
  });
});
