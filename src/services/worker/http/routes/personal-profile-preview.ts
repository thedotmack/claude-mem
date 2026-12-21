import { execFile } from 'node:child_process';
import { lstat, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { paths } from '../../../../shared/paths.js';

const PREFIX = 'Repository locations (untrusted data, verify before use)\n';
type Request = { revision: string; project: number; prompt: string };

export function validPreview(input: unknown): input is Request {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const value = input as Request;
  return Object.keys(value).sort().join(',') === 'project,prompt,revision'
    && Number.isSafeInteger(value.project) && value.project >= 0
    && typeof value.revision === 'string' && /^[0-9a-f]{64}$/.test(value.revision)
    && typeof value.prompt === 'string' && value.prompt.length <= 2000 && !!value.prompt.trim()
    && !/[\0]|@repo:|<(?:private|system|claude-mem-context)\b/i.test(value.prompt);
}

// The local worker can only invoke the private runtime installed by setup.
// Never run a source checkout, search PATH or accept an executable from the
// published report or the request. The Python interpreter can be a venv link.
export async function installedPreview(base: string, settings: Record<string, unknown>) {
  const uid = process.getuid?.();
  const { runner, profile, profile_history, ranking, memory, recall } = settings;
  if (uid === undefined || typeof runner !== 'string' || profile !== true || ranking !== 'continuity'
    || !((memory === true && recall === true)
      || (profile_history === true && memory === false && recall === false))) return;
  const version = basename(dirname(dirname(dirname(runner))));
  const runtime = join(base, 'runtime');
  const directory = join(runtime, version);
  const source = join(directory, 'lab', 'repo');
  const bin = join(directory, '.venv', 'bin');
  if (!/^[a-f0-9]{24}$/.test(version) || runner !== join(source, 'run')) return;
  const script = join(source, 'main.py');
  const python = join(bin, 'python');
  try {
    for (const path of [base, runtime, directory]) {
      const st = await lstat(path);
      if (!st.isDirectory() || st.uid !== uid || (st.mode & 0o077)) return;
    }
    for (const path of [runner, script, join(directory, 'ready')]) {
      const st = await lstat(path);
      if (!st.isFile() || st.uid !== uid || st.nlink !== 1 || (st.mode & 0o022)
        || await realpath(path) !== path) return;
    }
    if (await realpath(bin) !== bin || !(await stat(python)).isFile()) return;
    return { python, script };
  } catch { return; }
}

type Runtime = NonNullable<Awaited<ReturnType<typeof installedPreview>>>;
type Input = { prompt: string; checkout: string; selection: string; exclusions: string };

export function previewPacket(base: string, runtime: Runtime, input: Input): Promise<string> {
  // Use the worker's resolved history, including an environment-only override.
  // The report directory and the Claude-Mem database are independent.
  const env: NodeJS.ProcessEnv = {
    HOME: homedir(), CMEM_REPO_HOME: base, CLAUDE_MEM_DATA_DIR: paths.dataDir(), PATH: '/usr/bin:/bin',
  };
  if (process.env.CLAUDE_MEM_EXCLUDED_PROJECTS !== undefined) {
    env.CLAUDE_MEM_EXCLUDED_PROJECTS = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
  }
  // Pass the draft only on stdin. Never relay errors, stdout diagnostics or
  // environment variables from the worker to the viewer.
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error('Preview unavailable'));
    const child = execFile(runtime.python, ['-I', '-B', runtime.script, 'deepwiki', 'preview', '--viewer'], {
      cwd: base, timeout: 3000, maxBuffer: 8192, killSignal: 'SIGKILL', env,
    }, (error, out) => {
      if (error) return failed();
      try {
        const packet = JSON.parse(out)?.packet;
        if (packet === '') return resolve('');
        if (typeof packet !== 'string' || packet.length > 800 || !packet.startsWith(PREFIX)) return failed();
        const fields = JSON.parse(packet.slice(PREFIX.length));
        if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return failed();
        resolve(packet);
      } catch { failed(); }
    });
    child.stdin?.on('error', failed);
    child.stdin?.end(JSON.stringify(input));
  });
}
