import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import path, { win32 as windowsPath } from 'path';
import { fileURLToPath } from 'url';
import { removeTempDir } from '../helpers/temp-dir.js';
import {
  appendDirectoryToWindowsPathValue,
  createAdhocCodesigner,
  ensureDirectoryOnWindowsUserPath,
  ensureLauncherOnPath,
  launcherSignatureFixHint,
  ensureLocalBinOnShellPath,
  findExecutableOnPath,
  launcherFileEmbedsBundle,
  launcherOsBlockedMarkerPath,
  launcherProbeBlockedByImagePolicy,
  probeLauncherVersion,
  readLauncherOsBlockedMarker,
  removeInstalledLauncher,
  renameLauncherWithRetry,
  resolveLauncherBinaryPath,
  resolveLauncherBinDirectory,
  shellPathSetupMarkerComment,
  windowsSelfHealEditsUserPath,
  LAUNCHER_OS_BLOCKED_SELF_HEAL_SKIP_MS,
  type LauncherPlacementFileOperations,
  type LauncherCodesignRunner,
  type LauncherCompileRunner,
  type LauncherHostEnvironment,
  type LauncherInstallLogger,
  type LauncherVersionProbe,
  type LauncherVersionProbeRunner,
  type PowerShellRunner,
  WINDOWS_USER_PATH_APPEND_SCRIPT,
  resolveCompileBunPath,
} from '../../src/launcher/install-launcher.js';
import { readClaudeMemInstallShape } from '../../src/services/auto-update/auto-update-install-shape.js';
import { LAUNCHER_PROTOCOL } from '../../src/launcher/launcher-protocol.js';
import { bunCommonPaths } from '../../src/npx-cli/install/tool-path.js';
import { hookLauncherCheck, windowsShimScriptPaths } from '../../src/npx-cli/commands/doctor.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '../..');
const pluginRoot = path.join(projectRoot, 'plugin');
const ensureLauncherScriptPath = path.join(pluginRoot, 'scripts', 'ensure-launcher.cjs');
// Scratch HOMEs live inside the worktree, never the system temp dir or the real HOME.
const scratchParentDirectory = path.join(projectRoot, '.scratch', 'install-launcher-tests');
const isPosixHost = process.platform !== 'win32';

function makeScratchHome(): string {
  return mkdtempSync(path.join(scratchParentDirectory, 'home-'));
}

function posixHost(homeDirectory: string, environmentVariables: NodeJS.ProcessEnv = {}): LauncherHostEnvironment {
  return {
    homeDirectory,
    platform: 'darwin',
    environmentVariables: { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', ...environmentVariables },
  };
}

function recordingLogger(): LauncherInstallLogger & { lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (line) => lines.push(`info: ${line}`),
    success: (line) => lines.push(`success: ${line}`),
    warn: (line) => lines.push(`warn: ${line}`),
  };
}

/** A shell script standing in for a compiled launcher: prints `printedVersion` for --version. */
function writeFakeLauncher(binaryPath: string, printedVersion: string): void {
  mkdirSync(path.dirname(binaryPath), { recursive: true });
  writeFileSync(binaryPath, `#!/bin/sh\necho ${printedVersion}\n`);
  chmodSync(binaryPath, 0o755);
}

/**
 * A launcher stand-in whose --version is killed before it can print, the way
 * macOS 27 SIGKILLs a launcher whose code signature it rejects (#5247). The
 * comment lines carry the bundle markers a real compiled launcher embeds.
 */
function writeKilledLauncher(binaryPath: string, { withBundleMarkers = true } = {}): void {
  mkdirSync(path.dirname(binaryPath), { recursive: true });
  const markerLines = withBundleMarkers
    ? ['# usage: claude-mem hook <platform> <event>', '# continuing without memory']
    : [];
  writeFileSync(binaryPath, ['#!/bin/sh', 'kill -KILL $$', ...markerLines, ''].join('\n'));
  chmodSync(binaryPath, 0o755);
}

/** Records the compile invocation and writes a fake launcher at --outfile. */
function fakeCompile(printedVersion = String(LAUNCHER_PROTOCOL)): LauncherCompileRunner & { calls: Array<{ bunPath: string; compileArguments: string[]; workingDirectory: string }> } {
  const calls: Array<{ bunPath: string; compileArguments: string[]; workingDirectory: string }> = [];
  const runner = ((bunPath: string, compileArguments: string[], workingDirectory: string) => {
    calls.push({ bunPath, compileArguments, workingDirectory });
    writeFakeLauncher(compileArguments[compileArguments.indexOf('--outfile') + 1], printedVersion);
    return { status: 0, stderr: '' };
  }) as LauncherCompileRunner & { calls: typeof calls };
  runner.calls = calls;
  return runner;
}

const compileMustNotRun: LauncherCompileRunner = () => {
  throw new Error('compile must not run when the launcher is current');
};

/** Records the codesign invocation; optionally rewrites the binary to `printedVersion` (stand-in for a valid signature). */
function fakeCodesign(rewritePrintedVersion?: string): LauncherCodesignRunner & { calls: string[] } {
  const calls: string[] = [];
  const runner = ((binaryPath: string) => {
    calls.push(binaryPath);
    if (rewritePrintedVersion !== undefined) writeFakeLauncher(binaryPath, rewritePrintedVersion);
    return { status: 0, stderr: '' };
  }) as LauncherCodesignRunner & { calls: typeof calls };
  runner.calls = calls;
  return runner;
}

const codesignMustNotRun: LauncherCodesignRunner = () => {
  throw new Error('codesign must not run off darwin');
};

/** Signing is a no-op for fake compiles, so no test reaches the real `codesign`. */
const codesignNoop: LauncherCodesignRunner = () => ({ status: 0, stderr: '' });

/** The thrown error's message, so a test can assert on more than one fragment of it. */
function thrownMessage(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected the action to throw');
}

/**
 * Zeroes the signature blob of a 64-bit Mach-O, so `codesign --force --sign -`
 * refuses it with "invalid or unsupported format for signature" — the way it
 * refuses Bun 1.3.12's `--compile` output (#4947). Corrupting the blob rather
 * than trusting the installed Bun to emit a malformed signature keeps the
 * regression test meaningful if a later Bun signs its output correctly.
 */
function zeroMachOCodeSignature(binaryPath: string): void {
  const binary = readFileSync(binaryPath);
  if (binary.readUInt32LE(0) !== 0xfeedfacf) {
    throw new Error(`${binaryPath} is not a 64-bit Mach-O`);
  }
  const loadCommandCount = binary.readUInt32LE(16);
  let loadCommandOffset = 32;
  for (let loadCommandIndex = 0; loadCommandIndex < loadCommandCount; loadCommandIndex++) {
    // LC_CODE_SIGNATURE, the load command that points at the embedded blob.
    if (binary.readUInt32LE(loadCommandOffset) === 0x1d) {
      const signatureOffset = binary.readUInt32LE(loadCommandOffset + 8);
      const signatureSize = binary.readUInt32LE(loadCommandOffset + 12);
      writeFileSync(binaryPath, binary.fill(0, signatureOffset, signatureOffset + signatureSize));
      return;
    }
    loadCommandOffset += binary.readUInt32LE(loadCommandOffset + 4);
  }
  throw new Error(`${binaryPath} has no LC_CODE_SIGNATURE load command to corrupt`);
}

beforeAll(() => {
  mkdirSync(scratchParentDirectory, { recursive: true });
});

afterAll(() => removeTempDir(scratchParentDirectory));

// bun build --compile on Windows cannot open its own bun.exe when that path has
// non-ASCII characters (#5038), so the compile goes through the 8.3 short path.
describe('resolveCompileBunPath (#5038)', () => {
  const cyrillicBun = 'C:\\Users\\Пользователь\\.bun\\bin\\bun.exe';
  const shortBun = String.raw`C:\Users\5F1B~1\BUN~1\bin\bun.exe`;
  const asciiBun = String.raw`C:\Users\alex\.bun\bin\bun.exe`;
  const powerShellReturning = (
    stdout: string,
    status: number | null = 0,
    stderr = '',
    spawnErrorMessage: string | null = null,
  ) => {
    const calls: Array<{ script: string; extraEnvironment: Record<string, string> }> = [];
    const runner = (script: string, extraEnvironment: Record<string, string>) => {
      calls.push({ script, extraEnvironment });
      return { status, stdout, stderr, spawnErrorMessage };
    };
    return Object.assign(runner, { calls });
  };

  it('compiles through the 8.3 short path when the Windows bun path is not ASCII', () => {
    const runPowerShell = powerShellReturning(`${shortBun}\r\n`);
    expect(resolveCompileBunPath(cyrillicBun, 'win32', runPowerShell)).toBe(shortBun);
    // The path goes in by env var, never interpolated into the script.
    expect(runPowerShell.calls).toHaveLength(1);
    expect(runPowerShell.calls[0].extraEnvironment).toEqual({ CLAUDE_MEM_BUN_PATH: cyrillicBun });
    expect(runPowerShell.calls[0].script).not.toContain(cyrillicBun);
  });

  it('keeps an ASCII path, and every POSIX path, without asking PowerShell', () => {
    const runPowerShell = powerShellReturning('unused');
    expect(resolveCompileBunPath(asciiBun, 'win32', runPowerShell)).toBe(asciiBun);
    expect(resolveCompileBunPath('/home/Пользователь/.bun/bin/bun', 'linux', runPowerShell)).toBe('/home/Пользователь/.bun/bin/bun');
    expect(runPowerShell.calls).toHaveLength(0);
  });

  it('fails loudly, naming the fix, when Windows has no ASCII short name', () => {
    // With 8.3 names disabled, ShortPath returns the long path unchanged.
    const message = thrownMessage(() => resolveCompileBunPath(cyrillicBun, 'win32', powerShellReturning(cyrillicBun)));
    expect(message).toContain(cyrillicBun);
    expect(message).toContain('non-ASCII');
    expect(message).toContain('npx claude-mem install');
    expect(message).toContain('no 8.3 short name');
  });

  it('reports a failed short-path lookup with its cause, not as a missing short name', () => {
    const exitMessage = thrownMessage(() => resolveCompileBunPath(cyrillicBun, 'win32', powerShellReturning('', 1)));
    expect(exitMessage).toContain('Could not look up the 8.3 short path');
    expect(exitMessage).toContain(cyrillicBun);
    expect(exitMessage).toContain('exit 1');
    expect(exitMessage).not.toContain('no 8.3 short name');

    const stderrMessage = thrownMessage(() => resolveCompileBunPath(cyrillicBun, 'win32', powerShellReturning('', 1, 'Exception calling GetFile\r\n')));
    expect(stderrMessage).toContain('Exception calling GetFile');

    const spawnFailureMessage = thrownMessage(() => resolveCompileBunPath(
      cyrillicBun,
      'win32',
      powerShellReturning('', null, '', 'spawn powershell.exe ENOENT'),
    ));
    expect(spawnFailureMessage).toContain('spawn powershell.exe ENOENT');
    expect(spawnFailureMessage).not.toContain('no 8.3 short name');
  });
});

describe('launcher bin dir and compile arguments per platform', () => {
  it('places claude-mem.exe in %LOCALAPPDATA%\\claude-mem\\bin on Windows', () => {
    const windowsHost: LauncherHostEnvironment = {
      homeDirectory: 'C:\\Users\\alex',
      platform: 'win32',
      environmentVariables: { LOCALAPPDATA: 'C:\\Users\\alex\\AppData\\Local' },
    };
    expect(resolveLauncherBinaryPath(windowsHost)).toBe('C:\\Users\\alex\\AppData\\Local\\claude-mem\\bin\\claude-mem.exe');
    expect(resolveLauncherBinaryPath({ ...windowsHost, environmentVariables: {} }))
      .toBe('C:\\Users\\alex\\AppData\\Local\\claude-mem\\bin\\claude-mem.exe');
  });

});

describe('launcherFileEmbedsBundle (#5247)', () => {
  const usageLineMarker = 'usage: claude-mem hook <platform> <event>';
  const failOpenMarker = 'continuing without memory';

  it('rejects a file that carries only one of the markers', () => {
    const launcherPath = path.join(makeScratchHome(), 'claude-mem');
    writeFileSync(launcherPath, `\0binary${usageLineMarker}\0tail`);
    expect(launcherFileEmbedsBundle(launcherPath)).toBe(false);
  });

  it('finds a marker that straddles a scan-chunk boundary', () => {
    const launcherPath = path.join(makeScratchHome(), 'claude-mem');
    // A compiled launcher is scanned in chunks; put the marker across a chunk
    // boundary (1 MiB is a whole number of 64 KiB chunks) to prove the overlap.
    const prefix = 'x'.repeat((1 << 20) - 8);
    writeFileSync(launcherPath, `${prefix}${usageLineMarker}${'x'.repeat(64)}${failOpenMarker}`);
    expect(launcherFileEmbedsBundle(launcherPath)).toBe(true);
  });

  it('finds every marker in the committed launcher bundle', () => {
    // Drift guard: the markers are copied from claude-mem-launcher.ts, so a
    // rewording there must not silently stop the rebuild detection (#5247).
    expect(launcherFileEmbedsBundle(path.join(pluginRoot, 'scripts', 'claude-mem-launcher.cjs'))).toBe(true);
  });

});

describe.skipIf(!isPosixHost)('ensureLauncherOnPath', () => {
  it('compiles into ~/.local/bin, renames into place and adds ~/.local/bin to the zsh rc', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const compile = fakeCompile();
    const logger = recordingLogger();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger, host, runCompile: compile, runCodesign: codesignNoop, invocationContext: 'npx-installer',
    });

    const binDirectory = path.join(scratchHome, '.local', 'bin');
    expect(ensureResult).toEqual({
      status: 'installed',
      binaryPath: path.join(binDirectory, 'claude-mem'),
      pathSetupOutcome: 'rc-file-updated',
    });
    expect(compile.calls).toHaveLength(1);
    const [{ bunPath, compileArguments, workingDirectory }] = compile.calls;
    expect(bunPath).toBe('/fake/bun');
    expect(workingDirectory).toBe(binDirectory);
    expect(compileArguments.slice(0, 4)).toEqual(['build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig']);
    expect(compileArguments[4]).toBe(path.join(pluginRoot, 'scripts', 'claude-mem-launcher.cjs'));
    expect(path.dirname(compileArguments[6])).toBe(binDirectory);
    // The temp outfile was renamed over the target; nothing else is left behind.
    expect(readdirSync(binDirectory)).toEqual(['claude-mem']);
    expect(logger.lines.filter((line) => line.includes('signing'))).toEqual([]);

    const zshrc = readFileSync(path.join(scratchHome, '.zshrc'), 'utf-8');
    expect(zshrc).toContain(shellPathSetupMarkerComment('claude-mem'));
    expect(zshrc).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(host.environmentVariables.PATH).toBe(`${binDirectory}:/usr/bin:/bin`);
  });

  it('skips the compile when the placed launcher is current, but still runs the rc check', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    writeFakeLauncher(resolveLauncherBinaryPath(host), String(LAUNCHER_PROTOCOL));
    let bunLookups = 0;

    const ensureResult = ensureLauncherOnPath({
      pluginRoot,
      resolveBunPath: () => { bunLookups++; return '/fake/bun'; },
      logger: recordingLogger(),
      host,
      runCompile: compileMustNotRun,
      invocationContext: 'session-start-self-heal',
    });

    expect(ensureResult).toMatchObject({ status: 'already-current', pathSetupOutcome: 'rc-file-updated' });
    expect(bunLookups).toBe(0);
    expect(readFileSync(path.join(scratchHome, '.zshrc'), 'utf-8')).toContain(shellPathSetupMarkerComment('claude-mem'));
  });

  it('self-heal treats a newer installed protocol as current (never downgrades)', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeFakeLauncher(binaryPath, String(LAUNCHER_PROTOCOL + 1));
    const logger = recordingLogger();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger, host, runCompile: compileMustNotRun, invocationContext: 'session-start-self-heal',
    });

    expect(ensureResult.status).toBe('already-current');
    expect(readFileSync(binaryPath, 'utf-8')).toContain(String(LAUNCHER_PROTOCOL + 1));
    expect(logger.lines.filter((line) => line.startsWith('warn:'))).toEqual([]);
  });

  it('the installer keeps a newer installed protocol and warns', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    writeFakeLauncher(resolveLauncherBinaryPath(host), String(LAUNCHER_PROTOCOL + 1));
    const logger = recordingLogger();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger, host, runCompile: compileMustNotRun, invocationContext: 'npx-installer',
    });

    expect(ensureResult).toMatchObject({ status: 'newer-protocol-kept', pathSetupOutcome: 'rc-file-updated' });
    expect(logger.lines.some((line) => line.startsWith('warn:') && line.includes('newer than this installer'))).toBe(true);
  });

  it('never replaces a claude-mem whose --version is not a bare integer', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeFakeLauncher(binaryPath, '13.28.0');
    const logger = recordingLogger();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger, host, runCompile: compileMustNotRun, invocationContext: 'npx-installer',
    });

    expect(ensureResult).toEqual({ status: 'foreign-binary-kept', binaryPath, pathSetupOutcome: null });
    expect(logger.lines).toEqual([`warn: ${binaryPath} exists and is not the claude-mem hook launcher (--version printed "13.28.0" instead of a protocol number); not replacing`]);
    expect(readFileSync(binaryPath, 'utf-8')).toContain('13.28.0');
  });

  // #5247: macOS 27 SIGKILLs a launcher whose code signature it rejects, so
  // `--version` never prints. That copy is ours to rebuild; classing it foreign
  // left users deleting the file by hand.
  it('rebuilds a killed launcher that embeds the claude-mem bundle, in both contexts (#5247)', () => {
    for (const invocationContext of ['npx-installer', 'session-start-self-heal'] as const) {
      const scratchHome = makeScratchHome();
      const host = posixHost(scratchHome);
      const binaryPath = resolveLauncherBinaryPath(host);
      writeKilledLauncher(binaryPath);
      const compile = fakeCompile();
      const logger = recordingLogger();

      const ensureResult = ensureLauncherOnPath({
        pluginRoot, resolveBunPath: () => '/fake/bun', logger, host, runCompile: compile, runCodesign: codesignNoop, invocationContext,
      });

      expect(compile.calls).toHaveLength(1);
      expect(ensureResult.status).toBe('installed');
      expect(logger.lines.some((line) => line.includes('is the claude-mem launcher, but --version was killed by SIGKILL'))).toBe(true);
      expect(spawnSync(binaryPath, ['--version'], { encoding: 'utf-8' }).stdout.trim()).toBe(String(LAUNCHER_PROTOCOL));
    }
  });

  it('still keeps a killed binary that does not embed the claude-mem bundle (#5247)', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeKilledLauncher(binaryPath, { withBundleMarkers: false });

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: compileMustNotRun, invocationContext: 'npx-installer',
    });

    expect(ensureResult).toEqual({ status: 'foreign-binary-kept', binaryPath, pathSetupOutcome: null });
  });

  it('never replaces a symlink, even one pointing at a launcher', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    const linkTargetPath = path.join(scratchHome, 'elsewhere', 'claude-mem');
    writeFakeLauncher(linkTargetPath, String(LAUNCHER_PROTOCOL - 1));
    mkdirSync(path.dirname(binaryPath), { recursive: true });
    symlinkSync(linkTargetPath, binaryPath);

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: compileMustNotRun, invocationContext: 'npx-installer',
    });

    expect(ensureResult.status).toBe('foreign-binary-kept');
    expect(lstatSync(binaryPath).isSymbolicLink()).toBe(true);
  });

  it('replaces a dangling symlink (e.g. into a deleted plugin cache)', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    mkdirSync(path.dirname(binaryPath), { recursive: true });
    symlinkSync(path.join(scratchHome, 'plugins', 'cache', '12.0.0', 'bin', 'claude-mem'), binaryPath);

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: fakeCompile(), runCodesign: codesignNoop, invocationContext: 'npx-installer',
    });

    expect(ensureResult.status).toBe('installed');
    expect(lstatSync(binaryPath).isSymbolicLink()).toBe(false);
    expect(spawnSync(binaryPath, ['--version'], { encoding: 'utf-8' }).stdout.trim()).toBe(String(LAUNCHER_PROTOCOL));
  });

  // #4934/#4940: the Bun discovery fixes live in the compiled launcher, so a
  // protocol-1 binary already on PATH must be recompiled, by the installer and
  // by the SessionStart self-heal alike, for existing installs to get them.
  it('recompiles a protocol-1 launcher from before the Bun discovery fixes, in both contexts (#4934)', () => {
    expect(LAUNCHER_PROTOCOL).toBeGreaterThanOrEqual(2);
    for (const invocationContext of ['npx-installer', 'session-start-self-heal'] as const) {
      const scratchHome = makeScratchHome();
      const host = posixHost(scratchHome, { PATH: `${path.join(scratchHome, '.local', 'bin')}:/usr/bin` });
      writeFakeLauncher(resolveLauncherBinaryPath(host), '1');
      const compile = fakeCompile();

      const ensureResult = ensureLauncherOnPath({
        pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: compile, runCodesign: codesignNoop, invocationContext,
      });

      expect(compile.calls).toHaveLength(1);
      expect(ensureResult.status).toBe('installed');
    }
  });

  it('reports bun-not-found without compiling', () => {
    const host = posixHost(makeScratchHome());
    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => null, logger: recordingLogger(), host, runCompile: compileMustNotRun, invocationContext: 'npx-installer',
    });
    expect(ensureResult.status).toBe('bun-not-found');
  });

  // #4933: Bun < 1.2.16 ignores BUN_BE_BUN, so a launcher compiled with it
  // re-execs itself forever when no `bun` is on the hook PATH.
  it('refuses to compile with a Bun older than 1.2.16, naming the version and the upgrade (#4933)', () => {
    const host = posixHost(makeScratchHome());
    expect(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', readBunVersion: () => '1.2.4', logger: recordingLogger(),
      host, runCompile: compileMustNotRun, runCodesign: codesignNoop, invocationContext: 'npx-installer',
    })).toThrow('Bun 1.2.4 at /fake/bun is older than 1.2.16');
    expect(existsSync(resolveLauncherBinaryPath(host))).toBe(false);
  });

  it('throws on a failed compile and leaves no temp file', () => {
    const scratchHome = makeScratchHome();
    const failingCompile: LauncherCompileRunner = () => ({ status: 1, stderr: 'error: boom\n' });
    expect(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host: posixHost(scratchHome), runCompile: failingCompile, runCodesign: codesignNoop, invocationContext: 'npx-installer',
    })).toThrow('bun build --compile failed (exit 1): error: boom');
    expect(readdirSync(path.join(scratchHome, '.local', 'bin'))).toEqual([]);
  });

  it('leaves no temp file when the compile succeeds but the rename fails', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    const compileThenBlockTarget: LauncherCompileRunner = (_bunPath, compileArguments) => {
      writeFakeLauncher(compileArguments[compileArguments.indexOf('--outfile') + 1], String(LAUNCHER_PROTOCOL));
      // A non-empty directory at the target makes rename(2) fail.
      mkdirSync(path.join(binaryPath, 'occupied'), { recursive: true });
      return { status: 0, stderr: '' };
    };
    expect(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: compileThenBlockTarget, runCodesign: codesignNoop, invocationContext: 'npx-installer',
    })).toThrow();
    expect(readdirSync(path.join(scratchHome, '.local', 'bin'))).toEqual(['claude-mem']);
  });

  it('throws before placing when the compiled binary prints the wrong protocol, leaving no temp file', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const message = thrownMessage(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: fakeCompile('garbage'), runCodesign: codesignNoop, invocationContext: 'npx-installer',
    }));
    expect(message).toContain(`compiled launcher printed protocol null, expected ${LAUNCHER_PROTOCOL}`);
    expect(message).not.toContain('signing');
    expect(readdirSync(path.join(scratchHome, '.local', 'bin'))).toEqual([]);
  });

  it.skipIf(!isPosixHost)('puts the --version failure in the error when the compiled binary does not run', () => {
    const scratchHome = makeScratchHome();
    const compileCrashingLauncher: LauncherCompileRunner = (_bunPath, compileArguments) => {
      const outfilePath = compileArguments[compileArguments.indexOf('--outfile') + 1];
      writeFileSync(outfilePath, '#!/bin/sh\necho "blocked by policy" >&2\nexit 5\n');
      chmodSync(outfilePath, 0o755);
      return { status: 0, stderr: '' };
    };
    expect(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host: posixHost(scratchHome), runCompile: compileCrashingLauncher, runCodesign: codesignNoop, invocationContext: 'npx-installer',
    })).toThrow(`compiled launcher printed protocol null, expected ${LAUNCHER_PROTOCOL} (--version exited 5: blocked by policy)`);
  });

  it('ad-hoc re-signs the compiled binary before the protocol probe (macOS 27 kills invalidly-signed builds, #4778)', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    // The compile output prints garbage — what probeLauncherVersion sees when
    // macOS kills the binary — and only the signing step, which must run
    // first, repairs it.
    const compileThenResign: LauncherCompileRunner = (_bunPath, compileArguments) => {
      writeFakeLauncher(compileArguments[compileArguments.indexOf('--outfile') + 1], 'garbage');
      return { status: 0, stderr: '' };
    };
    const codesign = fakeCodesign(String(LAUNCHER_PROTOCOL));

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host,
      runCompile: compileThenResign, runCodesign: codesign, invocationContext: 'npx-installer',
    });

    expect(ensureResult.status).toBe('installed');
    expect(codesign.calls).toEqual([path.join(binDirectory, `.claude-mem-${process.pid}.tmp`)]);
    expect(readdirSync(binDirectory)).toEqual(['claude-mem']);
  });

  it('verifies the signature strictly after re-signing (#5247)', () => {
    const invocations: string[][] = [];
    const signer = createAdhocCodesigner((args) => {
      invocations.push([...args]);
      return args[0] === '--verify'
        ? { status: 1, stderr: 'invalid page hash' }
        : { status: 0, stderr: '' };
    });

    expect(signer('/tmp/claude-mem')).toEqual({ status: 1, stderr: 'invalid page hash' });
    expect(invocations).toEqual([
      ['--remove-signature', '/tmp/claude-mem'],
      ['--force', '--sign', '-', '/tmp/claude-mem'],
      ['--verify', '--strict', '/tmp/claude-mem'],
    ]);
  });

  it('still installs on a fresh machine when signing fails but the launcher runs, and names bun upgrade (#5247)', () => {
    // A fresh install on macOS 26 with Bun < 1.4.1: signing fails, but the OS
    // still runs the binary. Refusing it would leave the hooks with no launcher.
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const logger = recordingLogger();
    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', readBunVersion: () => '1.3.13', logger, host,
      runCompile: fakeCompile(),
      runCodesign: () => ({ status: 1, stderr: 'main executable failed strict validation' }),
      invocationContext: 'npx-installer',
    });

    expect(ensureResult.status).toBe('installed');
    expect(spawnSync(resolveLauncherBinaryPath(host), ['--version'], { encoding: 'utf-8' }).stdout.trim())
      .toBe(String(LAUNCHER_PROTOCOL));
    expect(logger.lines.some((line) => line.startsWith('warn:')
      && line.includes('launcher signing or strict verification failed (exit 1): main executable failed strict validation')
      && line.includes('run `bun upgrade` (1.4.1 or newer)'))).toBe(true);
  });

  it('clears the old signature before re-signing, and reports only the sign step (#4947)', () => {
    const signer = createAdhocCodesigner((codesignArguments) => {
      // The clear fails and the sign succeeds: clearing is best effort, so the
      // clear's failure must neither stop the sign nor be reported.
      return codesignArguments[0] === '--remove-signature'
        ? { status: 1, stderr: 'code object is not signed at all\n' }
        : { status: 0, stderr: '' };
    });

    expect(signer('/tmp/claude-mem')).toEqual({ status: 0, stderr: '' });
  });

  it('reports the signing failure, not the successful clear, when only signing fails', () => {
    const signer = createAdhocCodesigner((codesignArguments) =>
      codesignArguments[0] === '--remove-signature'
        ? { status: 0, stderr: 'replacing existing signature\n' }
        : { status: 3, stderr: 'sign step failed\n' });

    // Returning the clear's result would hide the failure that matters.
    expect(signer('/tmp/claude-mem')).toEqual({ status: 3, stderr: 'sign step failed\n' });
  });

  it.skipIf(process.platform !== 'darwin')('installs a real build whose signature codesign --force cannot replace (Bun 1.3.12, #4947)', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const logger = recordingLogger();
    // Compile the real launcher bundle, then reproduce Bun 1.3.12's malformed
    // signature. No runCodesign: the real `codesign` runs the repair.
    const compileThenCorruptSignature: LauncherCompileRunner = (bunPath, compileArguments, workingDirectory) => {
      const compileResult = spawnSync(bunPath, compileArguments, { cwd: workingDirectory, encoding: 'utf-8' });
      zeroMachOCodeSignature(compileArguments[compileArguments.indexOf('--outfile') + 1]);
      return { status: compileResult.status, stderr: compileResult.stderr };
    };

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => process.execPath, logger, host,
      runCompile: compileThenCorruptSignature, invocationContext: 'npx-installer',
    });

    expect(ensureResult.status).toBe('installed');
    expect(logger.lines.filter((line) => line.includes('signing'))).toEqual([]);
    const placedBinaryPath = resolveLauncherBinaryPath(host);
    expect(spawnSync(placedBinaryPath, ['--version'], { encoding: 'utf-8' }).stdout.trim())
      .toBe(String(LAUNCHER_PROTOCOL));
    // The cleared signature is replaced by an ad-hoc one, not left absent.
    expect(spawnSync('codesign', ['-dv', placedBinaryPath], { encoding: 'utf-8' }).stderr)
      .toContain('flags=0x2(adhoc)');
  }, 60_000);

  it('quotes the signing failure when the probe cannot run the binary', () => {
    const scratchHome = makeScratchHome();
    // What macOS does to an invalidly-signed launcher: the exec fails before
    // the protocol can be printed.
    const compileCrashingLauncher: LauncherCompileRunner = (_bunPath, compileArguments) => {
      const outfilePath = compileArguments[compileArguments.indexOf('--outfile') + 1];
      writeFileSync(outfilePath, '#!/bin/sh\necho "killed on exec" >&2\nexit 137\n');
      chmodSync(outfilePath, 0o755);
      return { status: 0, stderr: '' };
    };
    const failingCodesign: LauncherCodesignRunner = () => ({
      status: 1,
      stderr: 'warning: first line\n.claude-mem-1.tmp: invalid or unsupported format for signature\n',
    });

    const message = thrownMessage(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host: posixHost(scratchHome),
      runCompile: compileCrashingLauncher, runCodesign: failingCodesign, invocationContext: 'npx-installer',
    }));

    // The protocol message still says what the probe saw ...
    expect(message).toContain(`compiled launcher printed protocol null, expected ${LAUNCHER_PROTOCOL}`);
    // ... and the actionable half names the signing failure, last stderr line only.
    expect(message).toContain('launcher signing or strict verification failed (exit 1): .claude-mem-1.tmp: invalid or unsupported format for signature');
    expect(message).not.toContain('warning: first line');
  });

  it('keeps an existing launcher when replacement signing fails (#5247)', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeFakeLauncher(binaryPath, '1');
    const original = readFileSync(binaryPath);
    const compile = fakeCompile();
    const failingCodesign: LauncherCodesignRunner = () => ({ status: 1, stderr: 'fake codesign failure\n' });
    const logger = recordingLogger();

    const message = thrownMessage(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', readBunVersion: () => '1.3.13', logger, host,
      runCompile: compile, runCodesign: failingCodesign, invocationContext: 'npx-installer',
    }));
    expect(message).toContain('launcher signing or strict verification failed (exit 1): fake codesign failure');
    expect(message).toContain(`kept the existing launcher at ${binaryPath} (protocol 1)`);
    expect(message).toContain('Bun 1.3.13 cannot produce a launcher macOS 27 accepts');
    expect(message).toContain('run `bun upgrade` (1.4.1 or newer), then `npx claude-mem install`');
    expect(readFileSync(binaryPath)).toEqual(original);
    expect(readdirSync(path.dirname(binaryPath))).toEqual(['claude-mem']);
  });

  it('does not suggest bun upgrade when a new enough Bun still fails to sign (#5247)', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    writeFakeLauncher(resolveLauncherBinaryPath(host), '1');
    const message = thrownMessage(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', readBunVersion: () => '1.4.4', logger: recordingLogger(), host,
      runCompile: fakeCompile(), runCodesign: () => ({ status: 1, stderr: 'fake codesign failure\n' }),
      invocationContext: 'npx-installer',
    }));
    expect(message).toContain('launcher signing or strict verification failed (exit 1): fake codesign failure');
    expect(message).not.toContain('bun upgrade');
  });

  it('only signs on darwin', () => {
    const scratchHome = makeScratchHome();
    const linuxHost: LauncherHostEnvironment = {
      homeDirectory: scratchHome, platform: 'linux', environmentVariables: { PATH: '/usr/bin', SHELL: '/bin/bash' },
    };

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host: linuxHost,
      runCompile: fakeCompile(), runCodesign: codesignMustNotRun, invocationContext: 'npx-installer',
    });

    expect(ensureResult.status).toBe('installed');
  });

  it('cleans stale placement leftovers but keeps a temp file a concurrent compile may own', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    mkdirSync(binDirectory, { recursive: true });
    const staleTemporaryPath = path.join(binDirectory, '.claude-mem-111.tmp');
    const freshTemporaryPath = path.join(binDirectory, '.claude-mem-222.tmp');
    // A pid no process can hold: that placement has exited, so its copy is stale.
    const renamedAsidePath = path.join(binDirectory, 'claude-mem.old-2147483646.exe');
    // A running placement's rollback copy must survive a concurrent cleanup.
    const liveRenamedAsideName = `claude-mem.old-${process.pid}.exe`;
    const liveRenamedAsidePath = path.join(binDirectory, liveRenamedAsideName);
    for (const leftoverPath of [staleTemporaryPath, freshTemporaryPath, renamedAsidePath, liveRenamedAsidePath]) writeFileSync(leftoverPath, '');
    const anHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(staleTemporaryPath, anHourAgo, anHourAgo);

    ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: fakeCompile(), runCodesign: codesignNoop, invocationContext: 'npx-installer',
    });

    expect(readdirSync(binDirectory).sort()).toEqual(['.claude-mem-222.tmp', 'claude-mem', liveRenamedAsideName].sort());
  });

  it('throws when the plugin root has no launcher bundle', () => {
    expect(() => ensureLauncherOnPath({
      pluginRoot: path.join(scratchParentDirectory, 'no-such-plugin'),
      resolveBunPath: () => '/fake/bun',
      logger: recordingLogger(),
      host: posixHost(makeScratchHome()),
      runCompile: compileMustNotRun,
      invocationContext: 'npx-installer',
    })).toThrow('launcher bundle missing');
  });
});

describe.skipIf(!isPosixHost)('ensureLocalBinOnShellPath keeps the Claude Code appender behavior', () => {
  it('is a no-op when ~/.local/bin is already on PATH', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome, { PATH: `/usr/bin:${path.join(scratchHome, '.local', 'bin')}` });
    expect(ensureLocalBinOnShellPath({ purposeLabel: 'Claude Code', logger: recordingLogger(), host })).toBe('already-on-path');
    expect(existsSync(path.join(scratchHome, '.zshrc'))).toBe(false);
  });

  it('leaves an rc that already exports ~/.local/bin untouched', () => {
    const scratchHome = makeScratchHome();
    const zshrcPath = path.join(scratchHome, '.zshrc');
    writeFileSync(zshrcPath, 'export PATH="$HOME/.local/bin:$PATH"\n');
    const logger = recordingLogger();
    expect(ensureLocalBinOnShellPath({ purposeLabel: 'Claude Code', logger, host: posixHost(scratchHome) })).toBe('rc-file-already-configured');
    expect(readFileSync(zshrcPath, 'utf-8')).toBe('export PATH="$HOME/.local/bin:$PATH"\n');
    expect(logger.lines).toEqual([`info: Claude Code PATH already configured in ${zshrcPath}`]);
  });

  it('appends the Claude Code block after existing content, keeping it intact', () => {
    const scratchHome = makeScratchHome();
    const zshrcPath = path.join(scratchHome, '.zshrc');
    writeFileSync(zshrcPath, 'alias ll="ls -l"');
    ensureLocalBinOnShellPath({ purposeLabel: 'Claude Code', logger: recordingLogger(), host: posixHost(scratchHome) });
    expect(readFileSync(zshrcPath, 'utf-8')).toBe(
      'alias ll="ls -l"\n\n# Added by claude-mem installer for Claude Code\nexport PATH="$HOME/.local/bin:$PATH"\n',
    );
  });

});

describe.skipIf(!isPosixHost)('probeLauncherVersion says why no protocol came back', () => {
  function writeScript(body: string): string {
    const scriptPath = path.join(makeScratchHome(), 'claude-mem');
    writeFileSync(scriptPath, `#!/bin/sh\n${body}\n`);
    chmodSync(scriptPath, 0o755);
    return scriptPath;
  }

  it('returns the protocol and no failure for the launcher', () => {
    expect(probeLauncherVersion(writeScript(`echo ${LAUNCHER_PROTOCOL}`))).toEqual({ protocol: LAUNCHER_PROTOCOL, failure: null, failedToStart: false, signal: null, exitStatus: null });
  });

  it('reports a non-zero exit with the last stderr line', () => {
    expect(probeLauncherVersion(writeScript('echo first >&2\necho "access denied" >&2\nexit 3')))
      .toEqual({ protocol: null, failure: 'exited 3: access denied', failedToStart: false, signal: null, exitStatus: 3 });
  });

  it('reports a kill signal', () => {
    const versionProbe = probeLauncherVersion(writeScript('kill -KILL $$'));
    expect(versionProbe.failure).toBe('killed by SIGKILL');
    expect(versionProbe.signal).toBe('SIGKILL');
  });

  it('reports a timeout', () => {
    expect(probeLauncherVersion(writeScript('exec sleep 5'), 200).failure).toBe('timed out after 200 ms');
  });

  it('reports a binary that cannot start as a spawn failure', () => {
    const scriptPath = writeScript('echo 1');
    chmodSync(scriptPath, 0o644);
    const versionProbe = probeLauncherVersion(scriptPath);
    expect(versionProbe.protocol).toBeNull();
    expect(versionProbe.failedToStart).toBe(true);
    expect(versionProbe.failure).toStartWith('could not start: ');
    expect(versionProbe.failure).toContain('EACCES');
  });

  it('reports a missing file', () => {
    expect(probeLauncherVersion(path.join(makeScratchHome(), 'claude-mem')).failure).toBe('file not found');
  });
});

describe('Windows user Path append (pure)', () => {
  const launcherDirectory = 'C:\\Users\\alex\\AppData\\Local\\claude-mem\\bin';

  it('appends when absent', () => {
    expect(appendDirectoryToWindowsPathValue('C:\\a;C:\\b', launcherDirectory))
      .toEqual({ alreadyPresent: false, updatedPathValue: `C:\\a;C:\\b;${launcherDirectory}` });
  });

  it('does not double a trailing semicolon and handles an empty Path', () => {
    expect(appendDirectoryToWindowsPathValue('C:\\a;', launcherDirectory).updatedPathValue).toBe(`C:\\a;${launcherDirectory}`);
    expect(appendDirectoryToWindowsPathValue('', launcherDirectory).updatedPathValue).toBe(launcherDirectory);
  });

  it('is idempotent, ignoring case, quotes and trailing separators', () => {
    const once = appendDirectoryToWindowsPathValue('C:\\a', launcherDirectory).updatedPathValue;
    expect(appendDirectoryToWindowsPathValue(once, launcherDirectory)).toEqual({ alreadyPresent: true, updatedPathValue: once });
    for (const existingSpelling of [launcherDirectory.toUpperCase(), `${launcherDirectory}\\`, `"${launcherDirectory}"`]) {
      expect(appendDirectoryToWindowsPathValue(`C:\\a;${existingSpelling}`, launcherDirectory).alreadyPresent).toBe(true);
    }
  });

  it('never truncates, even far past setx\'s 1024-character limit', () => {
    const longPath = Array.from({ length: 120 }, (_, index) => `C:\\tools\\very-long-directory-name-${index}`).join(';');
    expect(longPath.length).toBeGreaterThan(4000);
    const { updatedPathValue } = appendDirectoryToWindowsPathValue(longPath, launcherDirectory);
    expect(updatedPathValue.startsWith(longPath)).toBe(true);
    expect(updatedPathValue.length).toBe(longPath.length + 1 + launcherDirectory.length);
  });
});

describe('ensureDirectoryOnWindowsUserPath', () => {
  const launcherDirectory = 'C:\\Users\\alex\\AppData\\Local\\claude-mem\\bin';
  const windowsHost = (): LauncherHostEnvironment => ({
    homeDirectory: 'C:\\Users\\alex', platform: 'win32', environmentVariables: { PATH: 'C:\\Windows' },
  });

  function fakePowerShell(result: Partial<{ status: number | null; stdout: string; stderr: string; spawnErrorMessage: string | null }>): PowerShellRunner & { calls: Array<{ script: string; extraEnvironment: Record<string, string> }> } {
    const calls: Array<{ script: string; extraEnvironment: Record<string, string> }> = [];
    const runner = ((script: string, extraEnvironment: Record<string, string>) => {
      calls.push({ script, extraEnvironment });
      return { status: 0, stdout: '', stderr: '', spawnErrorMessage: null, ...result };
    }) as PowerShellRunner & { calls: typeof calls };
    runner.calls = calls;
    return runner;
  }

  it('reads, checks and writes the raw registry value in ONE PowerShell call, passing only the directory', () => {
    const runPowerShell = fakePowerShell({ stdout: 'added\r\n' });
    const host = windowsHost();
    expect(ensureDirectoryOnWindowsUserPath({ directory: launcherDirectory, logger: recordingLogger(), host, runPowerShell })).toBe('user-path-updated');
    expect(runPowerShell.calls).toHaveLength(1);
    const [{ script, extraEnvironment }] = runPowerShell.calls;
    expect(script).toBe(WINDOWS_USER_PATH_APPEND_SCRIPT);
    expect(extraEnvironment).toEqual({ CLAUDE_MEM_LAUNCHER_DIRECTORY: launcherDirectory });
    expect(host.environmentVariables.PATH).toBe(`C:\\Windows;${launcherDirectory}`);
  });

  it('reports already-on-user-path when PowerShell prints present', () => {
    const runPowerShell = fakePowerShell({ stdout: 'present\r\n' });
    expect(ensureDirectoryOnWindowsUserPath({ directory: launcherDirectory, logger: recordingLogger(), host: windowsHost(), runPowerShell })).toBe('already-on-user-path');
    expect(runPowerShell.calls).toHaveLength(1);
  });

  // #5830: a hidden -EncodedCommand PowerShell spawn matches antivirus
  // heuristics (Kaspersky), so it must not run when nothing needs editing.
  it('spawns no PowerShell when the directory is already on this process PATH', () => {
    for (const existingSpelling of [launcherDirectory, launcherDirectory.toUpperCase(), `"${launcherDirectory}\\"`]) {
      const runPowerShell = fakePowerShell({ stdout: 'added' });
      const processPath = `C:\\Windows;${existingSpelling}`;
      const host: LauncherHostEnvironment = { ...windowsHost(), environmentVariables: { PATH: processPath } };
      expect(ensureDirectoryOnWindowsUserPath({ directory: launcherDirectory, logger: recordingLogger(), host, runPowerShell })).toBe('already-on-user-path');
      expect(runPowerShell.calls).toHaveLength(0);
      expect(host.environmentVariables.PATH).toBe(processPath);
    }
  });

  it('includes the spawn error (timeout, ENOENT) instead of "exit null"', () => {
    const logger = recordingLogger();
    const runPowerShell = fakePowerShell({ status: null, spawnErrorMessage: 'spawnSync powershell.exe ETIMEDOUT' });
    expect(ensureDirectoryOnWindowsUserPath({ directory: launcherDirectory, logger, host: windowsHost(), runPowerShell })).toBe('user-path-update-failed');
    expect(logger.lines[0]).toBe('warn: Could not update the user Path: spawnSync powershell.exe ETIMEDOUT');
  });

  it('fails on a non-zero exit or an unexpected status word, leaving the process PATH alone', () => {
    for (const result of [{ status: 1, stderr: 'Access denied' }, { stdout: 'something else' }]) {
      const host = windowsHost();
      const logger = recordingLogger();
      expect(ensureDirectoryOnWindowsUserPath({ directory: launcherDirectory, logger, host, runPowerShell: fakePowerShell(result) })).toBe('user-path-update-failed');
      expect(logger.lines[0]).toStartWith('warn: Could not update the user Path: ');
      expect(host.environmentVariables.PATH).toBe('C:\\Windows');
    }
  });
});

describe('windowsSelfHealEditsUserPath (#6499)', () => {
  const claimMustNotRun = (): boolean => {
    throw new Error('claim must not run while this session can resolve claude-mem');
  };

  it('runs no PowerShell while this session can resolve claude-mem anywhere (#5835)', () => {
    for (const found of [
      'C:\\Users\\alex\\AppData\\Local\\claude-mem\\bin\\claude-mem.exe',
      'C:\\Users\\alex\\AppData\\Roaming\\npm\\claude-mem.cmd',
    ]) {
      expect(windowsSelfHealEditsUserPath({ claudeMemFoundOnPath: found, claimSelfHealAttempt: claimMustNotRun })).toBe(false);
    }
  });

  it('repairs the user Path once when claude-mem is nowhere on the session PATH (#6499)', () => {
    let claims = 0;
    expect(windowsSelfHealEditsUserPath({ claudeMemFoundOnPath: null, claimSelfHealAttempt: () => { claims += 1; return true; } })).toBe(true);
    expect(claims).toBe(1);
  });

  it('spends no second PowerShell once this version folder already claimed its repair (#6499)', () => {
    expect(windowsSelfHealEditsUserPath({ claudeMemFoundOnPath: null, claimSelfHealAttempt: () => false })).toBe(false);
  });
});

describe('WINDOWS_USER_PATH_APPEND_SCRIPT #5044 guards', () => {
  // Regression: https://github.com/thedotmack/claude-mem/issues/5044 — one run
  // of this script left HKCU\Environment\Path as an empty string and the
  // broadcast variable behind as an empty REG_SZ (PowerShell 5.1 passes $null
  // to string parameters as ""). The script is a published constant, so each
  // guard is pinned by asserting on its line and its position relative to the
  // write it must precede.
  const lines = WINDOWS_USER_PATH_APPEND_SCRIPT.split('\n');
  const indexOfLine = (fragment: string): number => lines.findIndex((line) => line.includes(fragment));
  const setValuePathIndex = indexOfLine("SetValue('Path'");

  it('refuses to write Path when the launcher directory env var is missing or empty (#5044)', () => {
    const guardIndex = indexOfLine("{ 'missing-launcher-directory'; exit 1 }");
    expect(guardIndex).toBeGreaterThan(-1);
    expect(guardIndex).toBeGreaterThan(indexOfLine(`$launcherDirectory = $env:`));
    // Before the present-check reads it too: ExpandEnvironmentVariables(null) would abort mid-script.
    expect(guardIndex).toBeLessThan(indexOfLine('& $normalizePathEntry $launcherDirectory'));
    expect(guardIndex).toBeLessThan(setValuePathIndex);
  });

  it('refuses to write a Path value shorter than the existing one (#5044)', () => {
    // An append can only ever grow the value; a shorter update is corruption.
    const guardIndex = indexOfLine("{ 'shortened-user-path'; exit 1 }");
    expect(guardIndex).toBeGreaterThan(-1);
    expect(guardIndex).toBeGreaterThan(indexOfLine('$updatedUserPath ='));
    expect(guardIndex).toBeLessThan(setValuePathIndex);
  });

  it('backs the existing value up to %LOCALAPPDATA%\\claude-mem\\user-path.bak before writing (#5044)', () => {
    const backupFileIndex = indexOfLine('user-path.bak');
    const writeBackupIndex = indexOfLine('[System.IO.File]::WriteAllText($backupFile, $existingUserPath)');
    expect(backupFileIndex).toBeGreaterThan(-1);
    expect(writeBackupIndex).toBeGreaterThan(backupFileIndex);
    expect(writeBackupIndex).toBeGreaterThan(indexOfLine('$existingUserPath ='));
    expect(writeBackupIndex).toBeLessThan(setValuePathIndex);
  });

  it('writes the backup only when the existing value is non-empty, so a later run never overwrites the last good copy (#5044)', () => {
    const nonEmptyGuardIndex = lines.findIndex((line) => line.trim() === 'if ($existingUserPath) {');
    const writeBackupIndex = indexOfLine('[System.IO.File]::WriteAllText($backupFile, $existingUserPath)');
    const closingBraceIndex = lines.findIndex((line, index) => index > writeBackupIndex && line.trim() === '}');
    expect(nonEmptyGuardIndex).toBeGreaterThan(-1);
    expect(nonEmptyGuardIndex).toBeLessThan(writeBackupIndex);
    expect(closingBraceIndex).toBeGreaterThan(writeBackupIndex);
    expect(closingBraceIndex).toBeLessThan(setValuePathIndex);
  });

  it('reports a failed backup on stderr without terminating the append (#5044)', () => {
    const catchLine = lines.find((line) => line.includes('catch {')) ?? '';
    expect(catchLine).toContain('[Console]::Error.WriteLine(');
    expect(catchLine).toContain('user-path-backup-failed');
    // Write-Error is terminating under $ErrorActionPreference = 'Stop'.
    expect(WINDOWS_USER_PATH_APPEND_SCRIPT).not.toContain('Write-Error');
    expect(WINDOWS_USER_PATH_APPEND_SCRIPT).not.toMatch(/catch \{\s*\}/);
  });

  it('deletes the broadcast variable through the registry API, leaving no empty value behind (#5044)', () => {
    expect(WINDOWS_USER_PATH_APPEND_SCRIPT).toContain("DeleteValue('CLAUDE_MEM_PATH_BROADCAST', $false)");
    // SetEnvironmentVariable(..., $null) keeps the value as "" on Windows PowerShell 5.1.
    expect(WINDOWS_USER_PATH_APPEND_SCRIPT).not.toContain("SetEnvironmentVariable('CLAUDE_MEM_PATH_BROADCAST', $null");
  });
});

describe.skipIf(!isPosixHost)('removeInstalledLauncher (uninstall)', () => {
  it('removes the placed launcher and names the rc line to remove, leaving the rc untouched', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeFakeLauncher(binaryPath, String(LAUNCHER_PROTOCOL));
    ensureLocalBinOnShellPath({ purposeLabel: 'claude-mem', logger: recordingLogger(), host: posixHost(scratchHome) });
    const zshrcBefore = readFileSync(path.join(scratchHome, '.zshrc'), 'utf-8');

    const removal = removeInstalledLauncher(host);

    expect(removal.removedBinaryPath).toBe(binaryPath);
    expect(existsSync(binaryPath)).toBe(false);
    expect(removal.pathCleanupHint).toContain(path.join(scratchHome, '.zshrc'));
    expect(removal.pathCleanupHint).toContain('export PATH="$HOME/.local/bin:$PATH"');
    expect(readFileSync(path.join(scratchHome, '.zshrc'), 'utf-8')).toBe(zshrcBefore);
  });

  it('names the fish PATH line the installer actually wrote', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome, { SHELL: '/usr/local/bin/fish' });
    writeFakeLauncher(resolveLauncherBinaryPath(host), String(LAUNCHER_PROTOCOL));
    ensureLocalBinOnShellPath({ purposeLabel: 'claude-mem', logger: recordingLogger(), host: posixHost(scratchHome, { SHELL: '/usr/local/bin/fish' }) });
    const configFish = path.join(scratchHome, '.config', 'fish', 'config.fish');
    const fishLine = `set -gx PATH ${path.join(scratchHome, '.local', 'bin')} $PATH`;
    expect(readFileSync(configFish, 'utf-8')).toContain(fishLine);

    const removal = removeInstalledLauncher(host);

    expect(removal.pathCleanupHint).toContain(configFish);
    expect(removal.pathCleanupHint).toContain(fishLine);
    expect(removal.pathCleanupHint).not.toContain('export PATH=');
  });

  it('leaves a claude-mem that is not our launcher in place', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeFakeLauncher(binaryPath, '13.28.0');
    expect(removeInstalledLauncher(host)).toEqual({ removedBinaryPath: null, pathCleanupHint: null });
    expect(existsSync(binaryPath)).toBe(true);
  });
});

describe.skipIf(!isPosixHost)('doctor hook launcher row', () => {
  it('fails (required) with the hook error string and the install fix when claude-mem is not on PATH', () => {
    const row = hookLauncherCheck(posixHost(makeScratchHome()));
    expect(row).toMatchObject({ name: 'Hook launcher', status: 'fail', required: true });
    expect(row.detail).toContain('Executable not found in $PATH: "claude-mem"');
    expect(row.detail).toContain('npx claude-mem install');
  });

  it('reports where, the protocol and the --version round trip when current', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
    const row = hookLauncherCheck(posixHost(scratchHome, { PATH: `${binDirectory}:/usr/bin` }), undefined, codesignNoop);
    expect(row).toMatchObject({ status: 'ok', required: true });
    expect(row.detail).toMatch(new RegExp(`^${path.join(binDirectory, 'claude-mem')} \\(protocol ${LAUNCHER_PROTOCOL}, --version \\d+ ms\\)$`));
  });

  it.each([
    ['skips the temporary npx CLI symlink', true],
    ['rejects the permanent CLI symlink', false],
  ])('%s when it precedes the launcher', (_name, temporary) => {
    const scratchHome = makeScratchHome();
    const installDirectory = temporary
      ? path.join(scratchHome, '_npx', 'abc123', 'node_modules')
      : path.join(scratchHome, 'npm-global');
    const cliScript = path.join(installDirectory, 'claude-mem', 'dist', 'npx-cli', 'index.js');
    const cliBin = path.join(installDirectory, '.bin');
    const launcherDirectory = path.join(scratchHome, 'launcher');
    writeFakeLauncher(cliScript, '13.41.0');
    mkdirSync(cliBin, { recursive: true });
    symlinkSync(cliScript, path.join(cliBin, 'claude-mem'));
    writeFakeLauncher(path.join(launcherDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));

    const row = hookLauncherCheck(posixHost(scratchHome, { PATH: `${cliBin}:${launcherDirectory}` }), cliScript, codesignNoop);

    expect(row).toMatchObject({ status: temporary ? 'ok' : 'fail', required: true });
    expect(row.detail).toContain(path.join(temporary ? launcherDirectory : cliBin, 'claude-mem'));
    if (temporary) {
      expect(row.detail).toContain(`protocol ${LAUNCHER_PROTOCOL}`);
    } else {
      expect(row.detail).toContain('printed "13.41.0" instead of a protocol number');
      expect(row.detail).toContain('npx claude-mem install');
    }
  });

  it('explains a recorded os-blocked marker when the launcher is missing entirely', () => {
    const scratchHome = makeScratchHome();
    const host = posixHost(scratchHome);
    const markerPath = launcherOsBlockedMarkerPath(host);
    mkdirSync(path.dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, JSON.stringify({ reason: 'exited -1073740760 (0xC0000428)', blockedAt: '2026-12-10T20:00:00.000Z' }));

    const row = hookLauncherCheck(host);

    expect(row).toMatchObject({ name: 'Hook launcher', status: 'fail', required: true });
    expect(row.detail).toContain('code-integrity policy');
    expect(row.detail).toContain('0xC0000428');
    expect(row.detail).toContain('2026-12-10T20:00:00.000Z');
  });

  it('fails with the policy-block row when the launcher on PATH is blocked by Windows code-integrity policy', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
    const row = hookLauncherCheck(
      posixHost(scratchHome, { PATH: `${binDirectory}:/usr/bin` }),
      undefined,
      codesignNoop,
      null,
      () => ({ protocol: null, failure: 'exited -1073740760 (0xC0000428)', failedToStart: false, signal: null, exitStatus: -1073740760 }),
    );

    expect(row).toMatchObject({ status: 'fail', required: true });
    expect(row.detail).toContain('code-integrity policy');
    expect(row.detail).toContain('Smart App Control');
  });

});

describe('Windows cmd-shim script paths', () => {
  it('resolves a cmd-shim %dp0% target and a pwsh $basedir target to the CLI script', () => {
    const shimPath = 'C:\\cache\\_npx\\hash\\node_modules\\.bin\\claude-mem.cmd';
    const cliScript = 'C:\\cache\\_npx\\hash\\node_modules\\claude-mem\\dist\\npx-cli\\index.js';
    const cmdText = '"%_prog%"  "%dp0%\\..\\claude-mem\\dist\\npx-cli\\index.js" %*\r\n';
    const ps1Text = '& "node$exe" "$basedir/../claude-mem/dist/npx-cli/index.js" $args\n';
    expect(windowsShimScriptPaths(shimPath, cmdText)).toEqual([cliScript]);
    expect(windowsShimScriptPaths(shimPath.replace(/\.cmd$/, '.ps1'), ps1Text)).toEqual([cliScript]);
  });
});

describe.skipIf(process.platform !== 'win32')('doctor hook launcher row on Windows', () => {
  let compiledLauncherPath: string;
  beforeAll(() => {
    compiledLauncherPath = path.join(makeScratchHome(), 'claude-mem.exe');
    const compiled = spawnSync(process.execPath, [
      'build', '--compile', path.join(pluginRoot, 'scripts', 'claude-mem-launcher.cjs'), '--outfile', compiledLauncherPath,
    ], { encoding: 'utf-8', timeout: 30_000 });
    if (compiled.status !== 0) throw new Error(`Launcher fixture compilation failed: ${compiled.error ?? compiled.stderr}`);
  }, 30_000);

  function windowsHost(homeDirectory: string, environmentVariables: NodeJS.ProcessEnv): LauncherHostEnvironment {
    return { homeDirectory, platform: 'win32', environmentVariables };
  }

  function writeCompiledLauncher(binaryPath: string): void {
    mkdirSync(path.dirname(binaryPath), { recursive: true });
    copyFileSync(compiledLauncherPath, binaryPath);
  }

  function writeCmdShim(cmdPath: string, relativeScriptPath: string): void {
    mkdirSync(path.dirname(cmdPath), { recursive: true });
    writeFileSync(
      cmdPath,
      `@ECHO off\r\n"%_prog%"  "%dp0%\\${relativeScriptPath}" %*\r\n`,
    );
  }

  it('reports an earlier npm .cmd shim, in PATHEXT order', () => {
    const scratchHome = makeScratchHome();
    const npmDirectory = path.join(scratchHome, 'npm');
    const launcherDirectory = path.join(scratchHome, 'launcher');
    mkdirSync(npmDirectory, { recursive: true });
    mkdirSync(launcherDirectory, { recursive: true });
    writeFileSync(path.join(npmDirectory, 'claude-mem.cmd'), '');
    writeFileSync(path.join(launcherDirectory, 'claude-mem.exe'), '');
    expect(findExecutableOnPath('claude-mem', `${npmDirectory};${launcherDirectory}`, 'win32'))
      .toBe(path.join(npmDirectory, 'claude-mem.cmd'));
    expect(findExecutableOnPath('claude-mem', `${npmDirectory};${launcherDirectory}`, 'win32', '.EXE'))
      .toBe(path.join(launcherDirectory, 'claude-mem.exe'));
  });

  it('skips npx\'s claude-mem.cmd wrapper and reports the launcher', () => {
    const scratchHome = makeScratchHome();
    // npx runs packages from npm's cache, `<cache>\\_npx\\<hash>\\node_modules`.
    const cliScript = path.join(scratchHome, '_npx', 'abc123', 'node_modules', 'claude-mem', 'dist', 'npx-cli', 'index.js');
    const npxBinDirectory = path.join(scratchHome, '_npx', 'abc123', 'node_modules', '.bin');
    mkdirSync(path.dirname(cliScript), { recursive: true });
    writeFileSync(cliScript, 'console.log("13.41.0")\n');
    writeCmdShim(path.join(npxBinDirectory, 'claude-mem.cmd'), '..\\claude-mem\\dist\\npx-cli\\index.js');
    const launcherDirectory = path.join(scratchHome, 'launcher');
    writeCompiledLauncher(path.join(launcherDirectory, 'claude-mem.exe'));

    const row = hookLauncherCheck(
      windowsHost(scratchHome, { PATH: `${npxBinDirectory};${launcherDirectory}` }),
      cliScript,
    );

    expect(row).toMatchObject({ status: 'ok', required: true });
    expect(row.detail).toContain(path.join(launcherDirectory, 'claude-mem.exe'));
    expect(row.detail).toContain(`protocol ${LAUNCHER_PROTOCOL}`);
  });

  it('fails when a permanent claude-mem.cmd wrapper is the running CLI and hides the launcher', () => {
    const scratchHome = makeScratchHome();
    const cliScript = path.join(scratchHome, 'npm-global', 'node_modules', 'claude-mem', 'dist', 'npx-cli', 'index.js');
    const globalBinDirectory = path.join(scratchHome, 'npm-global');
    mkdirSync(path.dirname(cliScript), { recursive: true });
    writeFileSync(cliScript, 'console.log("13.41.0")\n');
    writeCmdShim(path.join(globalBinDirectory, 'claude-mem.cmd'), 'node_modules\\claude-mem\\dist\\npx-cli\\index.js');
    const launcherDirectory = path.join(scratchHome, 'launcher');
    writeCompiledLauncher(path.join(launcherDirectory, 'claude-mem.exe'));

    const row = hookLauncherCheck(
      windowsHost(scratchHome, { PATH: `${globalBinDirectory};${launcherDirectory}` }),
      cliScript,
    );

    expect(row).toMatchObject({ status: 'fail', required: true });
    expect(row.detail).toContain(path.join(globalBinDirectory, 'claude-mem.cmd'));
    expect(row.detail).toContain('did not report a launcher protocol');
    expect(row.detail).toContain(`--version could not start: spawnSync ${path.join(globalBinDirectory, 'claude-mem.cmd')} EINVAL`);
    expect(row.detail).toContain('npx claude-mem install');
  });
});

describe.skipIf(!isPosixHost)('plugin/scripts/ensure-launcher.cjs under plain node', () => {
  const nodeExecutablePath = Bun.which('node');
  const bunExecutablePath = Bun.which('bun');
  // Bun's well-known system locations are searched regardless of PATH, so the
  // missing-Bun case only holds on a machine without one of those.
  const systemBunPresent = bunCommonPaths({}).some((candidate) => !candidate.startsWith(process.env.HOME ?? '\0') && existsSync(candidate));

  function runEnsureLauncherScript(scratchHome: string, extraEnvironment: Record<string, string>) {
    return spawnSync(nodeExecutablePath!, [ensureLauncherScriptPath], {
      encoding: 'utf-8',
      cwd: scratchHome,
      timeout: 60_000,
      // Built from scratch: nothing from the real HOME or this session leaks in.
      env: { HOME: scratchHome, PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', ...extraEnvironment },
    });
  }

  it('is built', () => {
    expect(nodeExecutablePath).toBeTruthy();
    expect(existsSync(ensureLauncherScriptPath)).toBe(true);
  });

  /**
   * A plugin root holding only the built launcher bundle (and optionally a
   * package.json): the checkout's plugin/ has no node_modules, which the
   * dependency check would report.
   */
  function ensureLauncherPluginRoot(packageManifest?: Record<string, unknown>): string {
    const fixtureRoot = mkdtempSync(path.join(scratchParentDirectory, 'plugin-root-'));
    mkdirSync(path.join(fixtureRoot, 'scripts'));
    copyFileSync(path.join(pluginRoot, 'scripts', 'claude-mem-launcher.cjs'), path.join(fixtureRoot, 'scripts', 'claude-mem-launcher.cjs'));
    if (packageManifest) writeFileSync(path.join(fixtureRoot, 'package.json'), JSON.stringify(packageManifest));
    return fixtureRoot;
  }

  const REINSTALL_FIX = 'Fix: run `npx claude-mem install`, then restart Claude Code.';
  const RESTART_FIX = 'Fix: restart Claude Code from a new terminal so it picks up the updated PATH.';

  /** The exact stdout contract for a failure: one JSON object, one line, nothing else. */
  function expectOneSystemMessage(stdout: string, failureReason: string, fix: string = REINSTALL_FIX): void {
    const systemMessage = `claude-mem: memory hooks are not active: ${failureReason}. ${fix}`;
    expect(stdout).toBe(`${JSON.stringify({ systemMessage })}\n`);
  }

  /** A `bun` on PATH that answers --version and fakes `build --compile`, so no real compile runs. */
  function writeFakeBun(scratchHome: string, compileOutcome: 'writes-current-launcher' | 'fails'): string {
    const fakeBunDirectory = path.join(scratchHome, 'fake-bun-bin');
    mkdirSync(fakeBunDirectory, { recursive: true });
    const compileBody = compileOutcome === 'fails'
      ? 'echo "error: fake compile failure" >&2\nexit 1\n'
      : `while [ "$#" -gt 0 ]; do if [ "$1" = "--outfile" ]; then printf '#!/bin/sh\\necho ${LAUNCHER_PROTOCOL}\\n' > "$2"; chmod 755 "$2"; fi; shift; done\nexit 0\n`;
    writeFileSync(
      path.join(fakeBunDirectory, 'bun'),
      `#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.3.9; exit 0; fi\n${compileBody}`,
    );
    chmodSync(path.join(fakeBunDirectory, 'bun'), 0o755);
    return fakeBunDirectory;
  }

  /** A `bun` on PATH that answers --version and installs one dependency into the cwd, as `bun install` does. */
  function writeFakeBunThatInstallsDependency(scratchHome: string, dependencyName: string): string {
    const fakeBunDirectory = path.join(scratchHome, 'fake-bun-install-bin');
    mkdirSync(fakeBunDirectory, { recursive: true });
    writeFileSync(
      path.join(fakeBunDirectory, 'bun'),
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo 1.3.9; exit 0; fi',
        'if [ "$1" = "install" ]; then',
        `  mkdir -p "$PWD/node_modules/${dependencyName}"`,
        `  printf '{"name":"${dependencyName}","version":"1.3.0"}' > "$PWD/node_modules/${dependencyName}/package.json"`,
        '  exit 0',
        'fi',
        'exit 1',
        '',
      ].join('\n'),
    );
    chmodSync(path.join(fakeBunDirectory, 'bun'), 0o755);
    return fakeBunDirectory;
  }

  /** A `bun` on PATH whose `install` records each call in a counter file and fails, as a broken registry would. */
  function writeFakeBunWhoseInstallFails(scratchHome: string, installCounterPath: string): string {
    const fakeBunDirectory = path.join(scratchHome, 'fake-bun-failing-install-bin');
    mkdirSync(fakeBunDirectory, { recursive: true });
    writeFileSync(
      path.join(fakeBunDirectory, 'bun'),
      [
        '#!/bin/sh',
        'if [ "$1" = "--version" ]; then echo 1.3.9; exit 0; fi',
        `if [ "$1" = "install" ]; then echo attempt >> "${installCounterPath}"; exit 1; fi`,
        'exit 1',
        '',
      ].join('\n'),
    );
    chmodSync(path.join(fakeBunDirectory, 'bun'), 0o755);
    return fakeBunDirectory;
  }

  it('prints one systemMessage when CLAUDE_PLUGIN_ROOT is missing', () => {
    const scriptRun = runEnsureLauncherScript(makeScratchHome(), {});
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(scriptRun.stdout, 'CLAUDE_PLUGIN_ROOT is not set');
    expect(scriptRun.stderr).toBe('claude-mem ensure-launcher: CLAUDE_PLUGIN_ROOT is not set\n');
  });

  it('prints one systemMessage when the plugin root has no launcher bundle', () => {
    const missingPluginRoot = path.join(scratchParentDirectory, 'no-such-plugin');
    const scriptRun = runEnsureLauncherScript(makeScratchHome(), { CLAUDE_PLUGIN_ROOT: missingPluginRoot });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(scriptRun.stdout, `launcher bundle missing at ${path.join(missingPluginRoot, 'scripts', 'claude-mem-launcher.cjs')}`);
    expect(scriptRun.stderr.trim().split('\n')).toHaveLength(1);
  });

  it('exits 0 silently when the launcher is current and on PATH', () => {
    const scratchHome = makeScratchHome();
    writeFakeLauncher(path.join(scratchHome, '.local', 'bin', 'claude-mem'), String(LAUNCHER_PROTOCOL));
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${path.join(scratchHome, '.local', 'bin')}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expect(scriptRun.stdout).toBe('');
    expect(scriptRun.stderr).toBe('');
  });

  it('exits 0 silently when PATH reaches the launcher through a symlinked directory', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
    const symlinkedBinDirectory = path.join(scratchHome, 'linked-bin');
    symlinkSync(binDirectory, symlinkedBinDirectory);
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${symlinkedBinDirectory}:${binDirectory}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expect(scriptRun.stdout).toBe('');
  });

  it('asks for a reinstall when the launcher is current but its directory is still not on the hook PATH', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
    writeFileSync(path.join(scratchHome, '.zshrc'), 'export PATH="$HOME/.local/bin:$PATH"\n');
    const scriptRun = runEnsureLauncherScript(scratchHome, { CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot() });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(
      scriptRun.stdout,
      `the launcher was installed at ${path.join(binDirectory, 'claude-mem')} but Claude Code's PATH does not include ${binDirectory}`,
    );
  });

  it('prints one systemMessage naming the missing plugin dependencies', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
    const fixtureRoot = ensureLauncherPluginRoot({ dependencies: { zod: '^3', '@scope/present': '1' } });
    mkdirSync(path.join(fixtureRoot, 'node_modules', '@scope', 'present'), { recursive: true });
    writeFileSync(path.join(fixtureRoot, 'node_modules', '@scope', 'present', 'package.json'), '{}');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: fixtureRoot,
      PATH: `${binDirectory}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(scriptRun.stdout, 'plugin dependencies are missing (zod)');
  });

  it('self-heals plugin dependencies a marketplace update left uninstalled', () => {
    // Claude Code's marketplace updater writes the new version folder without
    // node_modules and never runs Setup, so the SessionStart self-heal must run
    // the plugin's own dependency installer instead of only reporting the gap.
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
    const fixtureRoot = ensureLauncherPluginRoot({ dependencies: { 'left-pad': '1.3.0' } });
    copyFileSync(path.join(pluginRoot, 'scripts', 'version-check.js'), path.join(fixtureRoot, 'scripts', 'version-check.js'));
    const fakeBunDirectory = writeFakeBunThatInstallsDependency(scratchHome, 'left-pad');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: fixtureRoot,
      PATH: `${binDirectory}:${fakeBunDirectory}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expect(scriptRun.stdout).toBe('');
    expect(existsSync(path.join(fixtureRoot, 'node_modules', 'left-pad', 'package.json'))).toBe(true);
  });

  it('attempts the dependency self-heal once per version folder, so a failing install never blocks every session', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
    const fixtureRoot = ensureLauncherPluginRoot({ dependencies: { 'left-pad': '1.3.0' } });
    copyFileSync(path.join(pluginRoot, 'scripts', 'version-check.js'), path.join(fixtureRoot, 'scripts', 'version-check.js'));
    const installCounterPath = path.join(scratchHome, 'bun-install-attempts');
    const fakeBunDirectory = writeFakeBunWhoseInstallFails(scratchHome, installCounterPath);
    const hookEnvironment = {
      CLAUDE_PLUGIN_ROOT: fixtureRoot,
      PATH: `${binDirectory}:${fakeBunDirectory}:/usr/bin:/bin`,
    };
    const firstRun = runEnsureLauncherScript(scratchHome, hookEnvironment);
    const secondRun = runEnsureLauncherScript(scratchHome, hookEnvironment);
    expect(firstRun.status).toBe(0);
    expect(secondRun.status).toBe(0);
    expectOneSystemMessage(firstRun.stdout, 'plugin dependencies are missing (left-pad)');
    expectOneSystemMessage(secondRun.stdout, 'plugin dependencies are missing (left-pad)');
    expect(readFileSync(installCounterPath, 'utf-8').trim().split('\n')).toEqual(['attempt']);
  });

  it('prints one systemMessage naming the shadowing claude-mem when another one comes first on PATH', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    const placedLauncherPath = path.join(binDirectory, 'claude-mem');
    writeFakeLauncher(placedLauncherPath, String(LAUNCHER_PROTOCOL));
    const shadowingDirectory = path.join(scratchHome, 'npm-global', 'bin');
    writeFakeLauncher(path.join(shadowingDirectory, 'claude-mem'), '13.28.0');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${shadowingDirectory}:${binDirectory}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(
      scriptRun.stdout,
      `another claude-mem at ${path.join(shadowingDirectory, 'claude-mem')} shadows the hook launcher at ${placedLauncherPath}`,
    );
  });

  it('prints one systemMessage when a foreign claude-mem sits at the launcher path', () => {
    const scratchHome = makeScratchHome();
    const placedLauncherPath = path.join(scratchHome, '.local', 'bin', 'claude-mem');
    writeFakeLauncher(placedLauncherPath, '13.28.0');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${path.dirname(placedLauncherPath)}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(scriptRun.stdout, `${placedLauncherPath} is not the claude-mem hook launcher and was left in place`);
  });

  it.skipIf(systemBunPresent)('prints one systemMessage when Bun is missing', () => {
    const scratchHome = makeScratchHome();
    const scriptRun = runEnsureLauncherScript(scratchHome, { CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot() });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(scriptRun.stdout, 'Bun was not found, so the claude-mem launcher could not be compiled');
    expect(existsSync(path.join(scratchHome, '.local', 'bin', 'claude-mem'))).toBe(false);
  });

  it('prints one systemMessage when the compile fails', () => {
    const scratchHome = makeScratchHome();
    const fakeBunDirectory = writeFakeBun(scratchHome, 'fails');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${fakeBunDirectory}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(scriptRun.stdout, 'bun build --compile failed (exit 1): error: fake compile failure');
    expect(existsSync(path.join(scratchHome, '.local', 'bin', 'claude-mem'))).toBe(false);
  });

  it('places the launcher and prints one systemMessage when the hook PATH does not include its directory', () => {
    const scratchHome = makeScratchHome();
    const fakeBunDirectory = writeFakeBun(scratchHome, 'writes-current-launcher');
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${fakeBunDirectory}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    // This run just added the directory to the rc file, so only a restart is needed.
    expectOneSystemMessage(
      scriptRun.stdout,
      `the launcher was just installed at ${path.join(binDirectory, 'claude-mem')} and ${binDirectory} was added to your PATH, which this Claude Code session started without`,
      RESTART_FIX,
    );
    // The rc file is still fixed for the next Claude Code launch.
    expect(readFileSync(path.join(scratchHome, '.zshrc'), 'utf-8')).toContain(shellPathSetupMarkerComment('claude-mem'));
  });

  it('tells the person to add the directory to PATH themselves when CLAUDE_MEM_SKIP_SHELL_RC is set', () => {
    const scratchHome = makeScratchHome();
    const fakeBunDirectory = writeFakeBun(scratchHome, 'writes-current-launcher');
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${fakeBunDirectory}:/usr/bin:/bin`,
      CLAUDE_MEM_SKIP_SHELL_RC: '1',
    });
    expect(scriptRun.status).toBe(0);
    expectOneSystemMessage(
      scriptRun.stdout,
      `the launcher was installed at ${path.join(binDirectory, 'claude-mem')}, and CLAUDE_MEM_SKIP_SHELL_RC stopped the installer from adding ${binDirectory} to your PATH`,
      `Fix: add ${binDirectory} to your PATH, then restart Claude Code from a new terminal.`,
    );
    expect(existsSync(path.join(scratchHome, '.zshrc'))).toBe(false);
  });

  it('places the launcher silently when the hook PATH already includes its directory', () => {
    const scratchHome = makeScratchHome();
    const fakeBunDirectory = writeFakeBun(scratchHome, 'writes-current-launcher');
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${binDirectory}:${fakeBunDirectory}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expect(scriptRun.stdout).toBe('');
    expect(scriptRun.stderr).toContain(`claude-mem launcher installed at ${path.join(binDirectory, 'claude-mem')}`);
  });

  describe('the auto-update notice (plan Decision 7: only when an update may have left the install not working)', () => {
    const NOTICE_TARGET = '15.13.0';
    const NOTICE_PREVIOUS = '15.12.0';
    const MINUTE_MS = 60_000;
    /** The deadline the worker records with each attempt; any value works, since the launcher reads the recorded one. */
    const RECORDED_DEADLINE_MS = 90 * MINUTE_MS;
    /** One check cycle: the ceiling past which a supervisor pid still alive is taken for reused (AUTO_UPDATE_LIVE_SUPERVISOR_CEILING_MS). */
    const LIVE_SUPERVISOR_CEILING_MS = 24 * 60 * MINUTE_MS;

    /** A pid that is no longer running: a shell that already exited. */
    function exitedProcessId(): number {
      const exited = spawnSync('/bin/sh', ['-c', 'exit 0']);
      return exited.pid!;
    }

    /** A scratch HOME whose launcher is current and on PATH, so only the notice can print; returns the run's environment. */
    function currentLauncherHome(): { scratchHome: string; environment: Record<string, string> } {
      const scratchHome = makeScratchHome();
      const binDirectory = path.join(scratchHome, '.local', 'bin');
      writeFakeLauncher(path.join(binDirectory, 'claude-mem'), String(LAUNCHER_PROTOCOL));
      return { scratchHome, environment: { CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(), PATH: `${binDirectory}:/usr/bin:/bin` } };
    }

    function writeAutoUpdateState(dataDirectory: string, state: Record<string, unknown>): void {
      mkdirSync(dataDirectory, { recursive: true });
      writeFileSync(path.join(dataDirectory, 'auto-update-state.json'), JSON.stringify(state));
    }

    /**
     * A whole install under the scratch HOME's Claude config, as the
     * installer writes it: the cache folder with its dependencies, its
     * user-scope registration in installed_plugins.json, and the marketplace
     * copy with its worker script. Returns the paths the cases break.
     */
    function writeWholeInstall(scratchHome: string, version: string = NOTICE_TARGET) {
      const plugins = path.join(scratchHome, '.claude', 'plugins');
      const cacheFolder = path.join(plugins, 'cache', 'thedotmack', 'claude-mem', version);
      mkdirSync(path.join(cacheFolder, 'node_modules'), { recursive: true });
      mkdirSync(path.join(cacheFolder, 'scripts'), { recursive: true });
      writeFileSync(path.join(cacheFolder, 'scripts', 'worker-service.cjs'), '');
      writeFileSync(path.join(plugins, 'installed_plugins.json'), JSON.stringify({
        version: 2,
        plugins: { 'claude-mem@thedotmack': [{ scope: 'user', installPath: cacheFolder, version }] },
      }));
      const marketplaceDirectory = path.join(plugins, 'marketplaces', 'thedotmack');
      const marketplaceWorkerScript = path.join(marketplaceDirectory, 'plugin', 'scripts', 'worker-service.cjs');
      mkdirSync(path.dirname(marketplaceWorkerScript), { recursive: true });
      writeFileSync(marketplaceWorkerScript, '');
      return { plugins, cacheFolder, marketplaceDirectory, marketplaceWorkerScript };
    }

    const lastOutcome = (result: string, extra: Record<string, unknown> = {}) => ({
      lastAttemptOutcome: {
        result,
        targetVersion: NOTICE_TARGET,
        previousVersion: NOTICE_PREVIOUS,
        finishedAt: Date.now() - 10 * MINUTE_MS,
        failureStage: 'prove-install',
        message: `Could not restore. Run: npx claude-mem@${NOTICE_PREVIOUS} update`,
        ...extra,
      },
    });

    const attemptInFlight = (startedMinutesAgo: number, supervisorPid: number | null, extra: Record<string, unknown> = {}) => ({
      inFlightAttempt: {
        targetVersion: NOTICE_TARGET,
        previousVersion: NOTICE_PREVIOUS,
        startedAt: Date.now() - startedMinutesAgo * MINUTE_MS,
        supervisorPid,
        supervisorDeadlineMs: RECORDED_DEADLINE_MS,
        ...extra,
      },
    });

    const notice = (systemMessage: string) => `${JSON.stringify({ systemMessage })}\n`;
    /**
     * The recorded fix for these restore_failed outcomes is the target's own
     * installer, which differs from what `npx claude-mem@<previousVersion>
     * update` would build: a launcher that built the fix again would be caught.
     */
    const RECORDED_FIX = `npx claude-mem@${NOTICE_TARGET} update`;
    const RESTORE_FAILED_NOTICE = `claude-mem may not work: the automatic update to ${NOTICE_TARGET} failed. Fix: run \`${RECORDED_FIX}\`, then restart Claude Code.`;
    const interruptedNotice = (halfWritten: string) => `claude-mem may not work: the automatic update to ${NOTICE_TARGET} did not finish (${halfWritten}). Fix: run \`npx claude-mem@${NOTICE_TARGET} update\`, then restart Claude Code.`;

    it('shows one systemMessage for a restore_failed outcome, with the fix it recorded, never one built from the previous version', () => {
      const { scratchHome, environment } = currentLauncherHome();
      writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), lastOutcome('restore_failed', { fixCommand: RECORDED_FIX, fixCommandWhen: 'now' }));
      const scriptRun = runEnsureLauncherScript(scratchHome, environment);
      expect(scriptRun.status).toBe(0);
      expect(scriptRun.stdout).toBe(notice(RESTORE_FAILED_NOTICE));
      expect(scriptRun.stdout).not.toContain(`npx claude-mem@${NOTICE_PREVIOUS} update`);
      expect(scriptRun.stderr).toBe('');
    });

    it('prints the whole instruction: once the update still running has finished, or once a newer release is out', () => {
      const cases: Array<[Record<string, unknown>, string]> = [
        [
          { fixCommand: `npx claude-mem@${NOTICE_PREVIOUS} update`, fixCommandWhen: 'once-the-running-update-has-finished', failureStage: 'installer-still-running' },
          `claude-mem may not work: the automatic update to ${NOTICE_TARGET} failed. Fix: once the update that is still running has finished, run \`npx claude-mem@${NOTICE_PREVIOUS} update\`, then restart Claude Code.`,
        ],
        [
          { fixCommand: 'npx claude-mem@latest update', fixCommandWhen: 'once-a-release-newer-than-the-target-is-out', failureStage: 'restore-blocked-by-schema' },
          `claude-mem may not work: the automatic update to ${NOTICE_TARGET} failed. Fix: once a claude-mem release newer than ${NOTICE_TARGET} is out, run \`npx claude-mem@latest update\`, then restart Claude Code.`,
        ],
      ];
      for (const [fix, expected] of cases) {
        const { scratchHome, environment } = currentLauncherHome();
        writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), lastOutcome('restore_failed', fix));
        expect(runEnsureLauncherScript(scratchHome, environment).stdout).toBe(notice(expected));
      }
    });

    // An attempt cut off without an outcome: a notice only while its
    // supervisor is gone and the install looks half-written.
    const halfWrittenCases: Array<[string, (install: ReturnType<typeof writeWholeInstall>) => string]> = [
      ['the folder installed_plugins.json points at is missing', (install) => {
        rmSync(install.cacheFolder, { recursive: true, force: true });
        return `the folder Claude Code loads claude-mem from (${install.cacheFolder}) is missing`;
      }],
      ['that folder has no node_modules', (install) => {
        rmSync(path.join(install.cacheFolder, 'node_modules'), { recursive: true, force: true });
        return `the folder Claude Code loads claude-mem from (${install.cacheFolder}) has no node_modules`;
      }],
      ['that folder carries .orphaned_at', (install) => {
        writeFileSync(path.join(install.cacheFolder, '.orphaned_at'), String(Date.now()));
        return `the folder Claude Code loads claude-mem from (${install.cacheFolder}) is marked as replaced (.orphaned_at)`;
      }],
      ['the marketplace copy lacks plugin/scripts/worker-service.cjs', (install) => {
        rmSync(install.marketplaceWorkerScript, { force: true });
        return `claude-mem's marketplace copy (${install.marketplaceDirectory}) has no plugin/scripts/worker-service.cjs`;
      }],
    ];
    it.each(halfWrittenCases)('detects %s from the installed files', (_name, breakInstall) => {
      const install = writeWholeInstall(makeScratchHome());
      const halfWritten = breakInstall(install);
      expect(readClaudeMemInstallShape({
        installedPluginsPath: path.join(install.plugins, 'installed_plugins.json'),
        marketplaceDirectory: install.marketplaceDirectory,
      })).toEqual({ kind: 'looks-half-written', what: halfWritten });
    });

    it('a dead supervisor and missing install folder: one systemMessage naming it, with the target installer', () => {
      const { scratchHome, environment } = currentLauncherHome();
      const halfWritten = halfWrittenCases[0][1](writeWholeInstall(scratchHome));
      writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), attemptInFlight(3, exitedProcessId()));
      const scriptRun = runEnsureLauncherScript(scratchHome, environment);
      expect(scriptRun.status).toBe(0);
      expect(scriptRun.stdout).toBe(notice(interruptedNotice(halfWritten)));
      expect(scriptRun.stderr).toBe('');
    });

    it('a supervisor pid still alive past the day ceiling is taken for reused: gone, so a half-written install shows the notice', () => {
      const { scratchHome, environment } = currentLauncherHome();
      const install = writeWholeInstall(scratchHome);
      rmSync(path.join(install.cacheFolder, 'node_modules'), { recursive: true, force: true });
      writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), attemptInFlight(LIVE_SUPERVISOR_CEILING_MS / MINUTE_MS + 1, process.pid));
      expect(runEnsureLauncherScript(scratchHome, environment).stdout)
        .toBe(notice(interruptedNotice(`the folder Claude Code loads claude-mem from (${install.cacheFolder}) has no node_modules`)));
    });

    it('no supervisor recorded by the recorded deadline: gone too, so a half-written install shows the notice', () => {
      const { scratchHome, environment } = currentLauncherHome();
      const install = writeWholeInstall(scratchHome);
      rmSync(install.cacheFolder, { recursive: true, force: true });
      writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), attemptInFlight(RECORDED_DEADLINE_MS / MINUTE_MS + 5, null));
      expect(runEnsureLauncherScript(scratchHome, environment).stdout)
        .toBe(notice(interruptedNotice(`the folder Claude Code loads claude-mem from (${install.cacheFolder}) is missing`)));
    });

    const silentCases: Array<[string, (scratchHome: string) => Record<string, unknown>]> = [
      ['applied', () => lastOutcome('applied')],
      ['failed (the previous version still runs)', () => lastOutcome('failed')],
      ['restored', () => lastOutcome('restored')],
      ['restore_failed that a ready worker has since resolved', () => lastOutcome('restore_failed', { fixCommand: RECORDED_FIX, resolvedAt: Date.now() - MINUTE_MS, resolvedWithWorkerVersion: NOTICE_PREVIOUS })],
      ['a dead supervisor on an install that looks whole (the false alarm a reboot used to raise)', (scratchHome) => { writeWholeInstall(scratchHome); return attemptInFlight(3, exitedProcessId()); }],
      ['a supervisor still alive, past its deadline, on a half-written install', (scratchHome) => {
        rmSync(writeWholeInstall(scratchHome).cacheFolder, { recursive: true, force: true });
        return attemptInFlight(120, process.pid);
      }],
      ['no supervisor recorded yet inside the deadline, on a half-written install', (scratchHome) => {
        rmSync(writeWholeInstall(scratchHome).cacheFolder, { recursive: true, force: true });
        return attemptInFlight(5, null);
      }],
      ['an interrupted update a ready worker has since resolved, on a half-written install', (scratchHome) => {
        rmSync(writeWholeInstall(scratchHome).cacheFolder, { recursive: true, force: true });
        return attemptInFlight(3, exitedProcessId(), { resolvedAt: Date.now() - MINUTE_MS, resolvedWithWorkerVersion: NOTICE_PREVIOUS });
      }],
    ];
    for (const [name, buildState] of silentCases) {
      it(`stays silent for ${name}`, () => {
        const { scratchHome, environment } = currentLauncherHome();
        writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), buildState(scratchHome));
        const scriptRun = runEnsureLauncherScript(scratchHome, environment);
        expect(scriptRun.status).toBe(0);
        expect(scriptRun.stdout).toBe('');
        expect(scriptRun.stderr).toBe('');
      });
    }

    it('a dead supervisor with an installed_plugins.json that does not parse: no notice, why in the debug log, exit 0', () => {
      const { scratchHome, environment } = currentLauncherHome();
      const install = writeWholeInstall(scratchHome);
      writeFileSync(path.join(install.plugins, 'installed_plugins.json'), '{"plugins": ');
      writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), attemptInFlight(3, exitedProcessId()));
      const scriptRun = runEnsureLauncherScript(scratchHome, environment);
      expect(scriptRun.status).toBe(0);
      expect(scriptRun.stdout).toBe('');
      expect(scriptRun.stderr).toContain('claude-mem ensure-launcher: could not check the install for an interrupted update: Corrupt JSON file, refusing to overwrite');
    });

    it('reads the install where CLAUDE_CONFIG_DIR puts it', () => {
      const { scratchHome, environment } = currentLauncherHome();
      const elsewhere = makeScratchHome();
      const install = writeWholeInstall(elsewhere);
      rmSync(path.join(install.cacheFolder, 'node_modules'), { recursive: true, force: true });
      writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), attemptInFlight(3, exitedProcessId()));
      expect(runEnsureLauncherScript(scratchHome, { ...environment, CLAUDE_CONFIG_DIR: path.join(elsewhere, '.claude') }).stdout)
        .toBe(notice(interruptedNotice(`the folder Claude Code loads claude-mem from (${install.cacheFolder}) has no node_modules`)));
    });

    it('reads the state from the data dir settings.json names, the rule the worker uses', () => {
      const { scratchHome, environment } = currentLauncherHome();
      const customDataDirectory = path.join(scratchHome, 'elsewhere', 'claude-mem-data');
      mkdirSync(path.join(scratchHome, '.claude-mem'), { recursive: true });
      writeFileSync(path.join(scratchHome, '.claude-mem', 'settings.json'), JSON.stringify({ CLAUDE_MEM_DATA_DIR: customDataDirectory }));
      writeAutoUpdateState(customDataDirectory, lastOutcome('restore_failed', { fixCommand: RECORDED_FIX }));
      expect(runEnsureLauncherScript(scratchHome, environment).stdout).toBe(notice(RESTORE_FAILED_NOTICE));
    });

    it('prints the notice as the one systemMessage when the launcher check fails too, and the launcher failure goes to stderr', () => {
      const scratchHome = makeScratchHome();
      writeAutoUpdateState(path.join(scratchHome, '.claude-mem'), lastOutcome('restore_failed', { fixCommand: RECORDED_FIX }));
      const scriptRun = runEnsureLauncherScript(scratchHome, {});
      expect(scriptRun.status).toBe(0);
      expect(scriptRun.stdout).toBe(notice(RESTORE_FAILED_NOTICE));
      expect(scriptRun.stderr).toBe('claude-mem ensure-launcher: CLAUDE_PLUGIN_ROOT is not set\n');
    });

    it('fails open on a state file that does not parse: no notice, why in the debug log, exit 0', () => {
      const { scratchHome, environment } = currentLauncherHome();
      mkdirSync(path.join(scratchHome, '.claude-mem'), { recursive: true });
      writeFileSync(path.join(scratchHome, '.claude-mem', 'auto-update-state.json'), '{"lastAttemptOutcome": ');
      const scriptRun = runEnsureLauncherScript(scratchHome, environment);
      expect(scriptRun.status).toBe(0);
      expect(scriptRun.stdout).toBe('');
      expect(scriptRun.stderr).toContain('auto-update-state.json is not valid JSON');
    });

    it('fails open on a state file it cannot read at all: no notice, why in the debug log, exit 0', () => {
      const { scratchHome, environment } = currentLauncherHome();
      mkdirSync(path.join(scratchHome, '.claude-mem', 'auto-update-state.json'), { recursive: true });
      const scriptRun = runEnsureLauncherScript(scratchHome, environment);
      expect(scriptRun.status).toBe(0);
      expect(scriptRun.stdout).toBe('');
      expect(scriptRun.stderr).toContain('claude-mem ensure-launcher: could not read the auto-update state: EISDIR');
    });
  });

  it.skipIf(!bunExecutablePath)('compiles a real launcher that prints the protocol, with empty stdout', () => {
    const scratchHome = makeScratchHome();
    const binDirectory = path.join(scratchHome, '.local', 'bin');
    const scriptRun = runEnsureLauncherScript(scratchHome, {
      CLAUDE_PLUGIN_ROOT: ensureLauncherPluginRoot(),
      PATH: `${binDirectory}:${path.dirname(bunExecutablePath!)}:/usr/bin:/bin`,
    });
    expect(scriptRun.status).toBe(0);
    expect(scriptRun.stdout).toBe('');
    const placedBinaryPath = path.join(binDirectory, 'claude-mem');
    expect(scriptRun.stderr).toContain(`claude-mem launcher installed at ${placedBinaryPath}`);
    expect(spawnSync(placedBinaryPath, ['--version'], { encoding: 'utf-8' }).stdout.trim()).toBe(String(LAUNCHER_PROTOCOL));
  });
});

// #5248: antivirus holds the .exe the probe just ran for over 15 s. The rename
// has to wait that out, and the cleanup in `finally` must not replace its error.
describe('launcher placement under a Windows file lock (#5248)', () => {
  function errorWithCode(code: string): NodeJS.ErrnoException {
    return Object.assign(new Error(`${code}: simulated`), { code });
  }

  /** Fails the first `failuresBeforeSuccess` renames with `code`, recording renames and sleeps. */
  function lockedFileOperations(code: string, failuresBeforeSuccess: number) {
    const sleeps: number[] = [];
    let renameCalls = 0;
    const fileOperations: LauncherPlacementFileOperations = {
      rename: () => {
        renameCalls++;
        if (renameCalls <= failuresBeforeSuccess) throw errorWithCode(code);
      },
      remove: () => {},
      sleep: (milliseconds) => sleeps.push(milliseconds),
    };
    return { fileOperations, sleeps, renameCount: () => renameCalls };
  }

  const fromPath = 'C:\\bin\\.claude-mem-1.tmp.exe';
  const toPath = 'C:\\bin\\claude-mem.exe';

  for (const lockCode of ['EBUSY', 'EPERM', 'EACCES']) {
    it(`waits out ${lockCode} and then succeeds`, () => {
      const locked = lockedFileOperations(lockCode, 3);
      renameLauncherWithRetry(fromPath, toPath, 'win32', locked.fileOperations);
      expect(locked.renameCount()).toBe(4);
      expect(locked.sleeps).toEqual([500, 500, 500]);
    });
  }

  it('waits longer than the 15 s hold measured in #5248', () => {
    const locked = lockedFileOperations('EBUSY', 31);
    renameLauncherWithRetry(fromPath, toPath, 'win32', locked.fileOperations);
    expect(locked.sleeps.reduce((total, milliseconds) => total + milliseconds, 0)).toBeGreaterThan(15_000);
  });

  it('names the lock and the directory when the wait runs out, and keeps the code', () => {
    const locked = lockedFileOperations('EBUSY', Number.MAX_SAFE_INTEGER);
    let thrownError: NodeJS.ErrnoException | undefined;
    try {
      renameLauncherWithRetry(fromPath, toPath, 'win32', locked.fileOperations);
    } catch (error: unknown) {
      thrownError = error as NodeJS.ErrnoException;
    }
    expect(thrownError?.code).toBe('EBUSY');
    expect(thrownError?.message).toContain('still EBUSY after waiting 20 s');
    expect(thrownError?.message).toContain('probably by antivirus');
    expect(thrownError?.message).toContain('exclude C:\\bin from scanning');
    expect(locked.renameCount()).toBe(41);
    expect(locked.sleeps).toHaveLength(40);
  });

  it('throws another error code at once', () => {
    const locked = lockedFileOperations('ENOSPC', 1);
    expect(() => renameLauncherWithRetry(fromPath, toPath, 'win32', locked.fileOperations)).toThrow('ENOSPC');
    expect(locked.renameCount()).toBe(1);
    expect(locked.sleeps).toEqual([]);
  });

  it('does not retry off Windows', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const locked = lockedFileOperations('EBUSY', 1);
      expect(() => renameLauncherWithRetry('/bin/from', '/bin/to', platform, locked.fileOperations)).toThrow('EBUSY');
      expect(locked.renameCount()).toBe(1);
      expect(locked.sleeps).toEqual([]);
    }
  });

  it.skipIf(!isPosixHost)('reports the rename error when the cleanup throws too', () => {
    const scratchHome = makeScratchHome();
    const logger = recordingLogger();
    const fileOperations: LauncherPlacementFileOperations = {
      rename: () => { throw errorWithCode('EBUSY'); },
      remove: () => { throw errorWithCode('EPERM'); },
      sleep: () => {},
    };

    expect(() => ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger, host: posixHost(scratchHome), runCompile: fakeCompile(), runCodesign: codesignNoop, invocationContext: 'npx-installer', placementFileOperations: fileOperations,
    })).toThrow('EBUSY');
    expect(logger.lines.some((line) => line.startsWith('warn: Could not remove') && line.includes('EPERM'))).toBe(true);
  });
});

// Smart App Control refuses an unsigned compiled launcher outright (#7060,
// upstream #5451): the --version probe dies with an image-rejection NTSTATUS
// before any of the launcher's code runs, so no install can place one that
// runs, and a copy placed earlier blocks once per hook exec.
describe('Windows code-integrity policy block (#7060)', () => {
  // The win32 host's path module turns the scratch path into one literal
  // backslash name that resolves from the process CWD, so the artifacts of
  // these tests land at the repo root instead of inside .scratch. Record the
  // root before the block and sweep the new backslash entries afterwards.
  let repoRootEntriesBefore = new Set<string>();
  beforeAll(() => {
    repoRootEntriesBefore = new Set(readdirSync('.'));
  });
  afterAll(() => {
    for (const entryName of readdirSync('.')) {
      if (!repoRootEntriesBefore.has(entryName) && entryName.startsWith('\\')) {
        rmSync(entryName, { recursive: true, force: true });
      }
    }
  });

  // STATUS_INVALID_IMAGE_HASH (0xC0000428), as Node reports it (signed int32)
  // and as a raw unsigned DWORD — both must classify.
  const blockedProbe: LauncherVersionProbe = {
    protocol: null,
    failure: 'exited -1073740760 (0xC0000428)',
    failedToStart: false,
    signal: null,
    exitStatus: -1073740760,
  };

  /**
   * A pluginRoot whose bundle sits at its win32-joined path: the ensure flow
   * joins with the host's path module, so on a POSIX test host the bundle
   * check needs the literal backslash path (a single odd file name under the
   * scratch home, removed with it).
   */
  function writeWin32PluginBundle(scratchHome: string): string {
    const pluginRoot = windowsPath.join(scratchHome, 'plugin');
    const bundlePath = windowsPath.join(pluginRoot, 'scripts', 'claude-mem-launcher.cjs');
    mkdirSync(path.dirname(bundlePath), { recursive: true });
    writeFileSync(bundlePath, '#!/bin/sh\n');
    return pluginRoot;
  }

  /** A win32 host whose bin dir lives under a scratch LOCALAPPDATA. */
  function windowsScratchHost(homeDirectory: string): LauncherHostEnvironment {
    return {
      homeDirectory,
      platform: 'win32',
      environmentVariables: { LOCALAPPDATA: homeDirectory, PATH: 'C:\\Windows\\System32' },
    };
  }

  function writeBlockedMarker(host: LauncherHostEnvironment, blockedAt = new Date().toISOString()): void {
    const markerPath = launcherOsBlockedMarkerPath(host);
    mkdirSync(path.dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, JSON.stringify({ reason: 'exited -1073740760 (0xC0000428)', blockedAt }));
  }

  it('classifies the image-rejection NTSTATUS codes, signed or unsigned', () => {
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: -1073740760 })).toBe(true); // 0xC0000428 signed
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: 3221226536 })).toBe(true); // 0xC0000428 unsigned
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: 3221227013 })).toBe(true); // 0xC0000605 STATUS_IMAGE_CERT_EXPIRED
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: 3221227014 })).toBe(true); // 0xC0000606 STATUS_IMAGE_CERT_REVOKED
  });

  it('does not classify crashes, signals, spawn failures or successes as policy blocks', () => {
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: 3221225477 })).toBe(false); // 0xC0000005 STATUS_ACCESS_VIOLATION
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: -1073741819 })).toBe(false); // 0xC0000005 signed
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: 3 })).toBe(false);
    expect(launcherProbeBlockedByImagePolicy({ exitStatus: null })).toBe(false);
  });

  it('places nothing and records the marker when Windows blocks the fresh compile at the probe', () => {
    const scratchHome = makeScratchHome();
    const host = windowsScratchHost(scratchHome);
    const compile = fakeCompile();
    const logger = recordingLogger();
    let probeCalls = 0;
    const probeLauncher: LauncherVersionProbeRunner = () => {
      probeCalls++;
      return blockedProbe;
    };

    const ensureResult = ensureLauncherOnPath({
      pluginRoot: writeWin32PluginBundle(scratchHome), resolveBunPath: () => '/fake/bun', logger, host, runCompile: compile, probeLauncher, invocationContext: 'npx-installer',
    });

    expect(ensureResult).toEqual({ status: 'os-blocked', binaryPath: resolveLauncherBinaryPath(host), pathSetupOutcome: null });
    expect(compile.calls).toHaveLength(1);
    // A policy block is standing: no antivirus-style retry, no second blocked exec.
    expect(probeCalls).toBe(1);
    expect(existsSync(resolveLauncherBinaryPath(host))).toBe(false);
    // The temp outfile was cleaned up, and the marker is readable at its path
    // (on a POSIX test host the win32-joined path is one literal file name, so
    // the marker lands beside the bin dir rather than inside it).
    expect(readdirSync(resolveLauncherBinDirectory(host))).toEqual([]);
    const marker = readLauncherOsBlockedMarker(host);
    expect(marker?.reason).toContain('exited');
    expect(marker?.ageMs).toBeLessThan(60_000);
    expect(logger.lines.some((line) => line.includes('Smart App Control') && line.includes('nothing was placed'))).toBe(true);
  });

  it('the session-start self-heal skips the compile while the os-blocked marker is fresh', () => {
    const scratchHome = makeScratchHome();
    const host = windowsScratchHost(scratchHome);
    writeBlockedMarker(host);

    const ensureResult = ensureLauncherOnPath({
      pluginRoot,
      resolveBunPath: () => '/fake/bun',
      logger: recordingLogger(),
      host,
      runCompile: compileMustNotRun,
      probeLauncher: () => {
        throw new Error('probe must not run while the marker is fresh');
      },
      invocationContext: 'session-start-self-heal',
    });

    expect(ensureResult).toEqual({ status: 'os-blocked', binaryPath: resolveLauncherBinaryPath(host), pathSetupOutcome: null });
  });

  it('a stale os-blocked marker does not stop the self-heal from retrying', () => {
    const scratchHome = makeScratchHome();
    const host = windowsScratchHost(scratchHome);
    writeBlockedMarker(host, new Date(Date.now() - LAUNCHER_OS_BLOCKED_SELF_HEAL_SKIP_MS - 60_000).toISOString());
    const compile = fakeCompile();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot: writeWin32PluginBundle(scratchHome),
      resolveBunPath: () => '/fake/bun',
      logger: recordingLogger(),
      host,
      runCompile: compile,
      probeLauncher: () => blockedProbe,
      invocationContext: 'session-start-self-heal',
    });

    expect(compile.calls).toHaveLength(1);
    expect(ensureResult.status).toBe('os-blocked'); // blocked again; the marker is refreshed
  });

  it('the npx installer ignores a fresh os-blocked marker and retries', () => {
    const scratchHome = makeScratchHome();
    const host = windowsScratchHost(scratchHome);
    writeBlockedMarker(host);
    const compile = fakeCompile();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot: writeWin32PluginBundle(scratchHome),
      resolveBunPath: () => '/fake/bun',
      logger: recordingLogger(),
      host,
      runCompile: compile,
      probeLauncher: () => blockedProbe,
      invocationContext: 'npx-installer',
    });

    expect(compile.calls).toHaveLength(1);
    expect(ensureResult.status).toBe('os-blocked');
  });

  it('removes a blocked launcher that embeds the bundle, without recompiling into the same block', () => {
    const scratchHome = makeScratchHome();
    const host = windowsScratchHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeKilledLauncher(binaryPath); // embeds the bundle markers; the probe verdict is injected anyway
    const compile = fakeCompile();
    const logger = recordingLogger();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot: writeWin32PluginBundle(scratchHome), resolveBunPath: () => '/fake/bun', logger, host, runCompile: compile, probeLauncher: () => blockedProbe, invocationContext: 'npx-installer',
    });

    expect(ensureResult).toEqual({ status: 'os-blocked', binaryPath, pathSetupOutcome: null });
    expect(compile.calls).toHaveLength(0);
    expect(existsSync(binaryPath)).toBe(false);
    expect(readLauncherOsBlockedMarker(host)).not.toBeNull();
    expect(logger.lines.some((line) => line.includes('removing it so hooks stop running into the block'))).toBe(true);
  });

  it('keeps a blocked binary that does not embed the bundle as foreign', () => {
    const scratchHome = makeScratchHome();
    const host = windowsScratchHost(scratchHome);
    const binaryPath = resolveLauncherBinaryPath(host);
    writeKilledLauncher(binaryPath, { withBundleMarkers: false });
    const logger = recordingLogger();

    const ensureResult = ensureLauncherOnPath({
      pluginRoot, resolveBunPath: () => '/fake/bun', logger, host, runCompile: compileMustNotRun, probeLauncher: () => blockedProbe, invocationContext: 'npx-installer',
    });

    expect(ensureResult).toEqual({ status: 'foreign-binary-kept', binaryPath, pathSetupOutcome: null });
    expect(existsSync(binaryPath)).toBe(true);
    expect(readLauncherOsBlockedMarker(host)).toBeNull();
  });

  it('clears the marker once a launcher is placed', () => {
    const scratchHome = makeScratchHome();
    const host = windowsScratchHost(scratchHome);
    writeBlockedMarker(host);
    const compile = fakeCompile();
    const probeLauncher: LauncherVersionProbeRunner = () =>
      ({ protocol: LAUNCHER_PROTOCOL, failure: null, failedToStart: false, signal: null, exitStatus: null });

    const ensureResult = ensureLauncherOnPath({
      pluginRoot: writeWin32PluginBundle(scratchHome), resolveBunPath: () => '/fake/bun', logger: recordingLogger(), host, runCompile: compile, probeLauncher, invocationContext: 'npx-installer',
    });

    expect(ensureResult.status).toBe('installed');
    expect(existsSync(resolveLauncherBinaryPath(host))).toBe(true);
    expect(readLauncherOsBlockedMarker(host)).toBeNull();
  });
});

// #5247 (suggestion 2): a rebuild the OS killed must name the Bun upgrade, not
// another install, which cannot help while Bun is below 1.4.1.
describe('launcherSignatureFixHint', () => {
  const killed = { protocol: null, failure: 'killed by SIGKILL', failedToStart: false, signal: 'SIGKILL', exitStatus: null } as const;
  const exited = { protocol: null, failure: 'exited 5', failedToStart: false, signal: null, exitStatus: 5 } as const;

  it('names the Bun upgrade when macOS killed the rebuild and Bun is below 1.4.1', () => {
    const hint = launcherSignatureFixHint('darwin', killed, '1.3.9');
    expect(hint).toContain('bun upgrade');
    expect(hint).toContain('1.4.1');
    expect(hint).toContain('reinstalling cannot fix this');
  });

  it('says nothing when Bun is new enough to be signed', () => {
    expect(launcherSignatureFixHint('darwin', killed, '1.4.1')).toBe('');
    expect(launcherSignatureFixHint('darwin', killed, '1.6.0')).toBe('');
  });

  it('says nothing for a non-signal failure, another platform, or an unknown Bun version', () => {
    expect(launcherSignatureFixHint('darwin', exited, '1.3.9')).toBe('');
    expect(launcherSignatureFixHint('linux', killed, '1.3.9')).toBe('');
    expect(launcherSignatureFixHint('win32', killed, '1.3.9')).toBe('');
    expect(launcherSignatureFixHint('darwin', killed, null)).toBe('');
  });
});
