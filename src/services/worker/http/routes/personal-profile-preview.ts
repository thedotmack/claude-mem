import { execFile } from 'node:child_process';
import { lstat, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { paths } from '../../../../shared/paths.js';

const PREFIX = 'Repository locations (untrusted data, verify before use)\n';
type Request = { revision: string; project: number; prompt: string };
export type DecisionRequest = {
  revision: string;
  project: number;
  path: string;
  approach: string;
  reason: string;
  evidence: string;
  share: boolean;
};
export type ReviewedLesson = {
  id: number;
  path: string;
  kind: 'decision' | 'success' | 'failure';
  approach: string;
  reason: string;
  evidence: string;
  share: boolean;
  status: 'current' | 'changed' | 'removed' | 'superseded';
  at?: number;
};

export function validPreview(input: unknown): input is Request {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const value = input as Request;
  return Object.keys(value).sort().join(',') === 'project,prompt,revision'
    && Number.isSafeInteger(value.project) && value.project >= 0
    && typeof value.revision === 'string' && /^[0-9a-f]{64}$/.test(value.revision)
    && typeof value.prompt === 'string' && value.prompt.length <= 2000 && !!value.prompt.trim()
    && !/[\0]|@repo:|<(?:private|system|claude-mem-context)\b/i.test(value.prompt);
}

function validLessonText(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  return trimmed.length >= 8 && trimmed.length <= 220 && !/[\0\r\n]/.test(trimmed);
}

export function validDecision(input: unknown): input is DecisionRequest {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const value = input as DecisionRequest;
  if (Object.keys(value).sort().join(',') !== 'approach,evidence,path,project,reason,revision,share') return false;
  if (!Number.isSafeInteger(value.project) || value.project < 0) return false;
  if (typeof value.revision !== 'string' || !/^[0-9a-f]{64}$/.test(value.revision)) return false;
  if (typeof value.path !== 'string' || !value.path || value.path.length > 220
    || value.path.startsWith('/') || /[\0\r\n\\]/.test(value.path)
    || value.path.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) return false;
  if (!validLessonText(value.approach) || !validLessonText(value.reason) || !validLessonText(value.evidence)) return false;
  return typeof value.share === 'boolean';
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

export class DecisionValidationError extends Error {
  readonly code: 'invalid_decision_text' | 'file_not_indexed';
  constructor(code: 'invalid_decision_text' | 'file_not_indexed') {
    super(code);
    this.code = code;
  }
}

type DecisionInput = {
  checkout: string;
  selection: string;
  exclusions: string;
  path: string;
  approach: string;
  reason: string;
  evidence: string;
  share: boolean;
};

function parseLesson(raw: unknown): ReviewedLesson | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(item.id) || (item.id as number) <= 0) return null;
  if (typeof item.path !== 'string' || !item.path || item.path.length > 220) return null;
  if (item.kind !== 'decision' && item.kind !== 'success' && item.kind !== 'failure') return null;
  if (typeof item.approach !== 'string' || typeof item.reason !== 'string' || typeof item.evidence !== 'string') return null;
  if (typeof item.share !== 'boolean') return null;
  if (item.status !== 'current' && item.status !== 'changed' && item.status !== 'removed' && item.status !== 'superseded') {
    return null;
  }
  const lesson: ReviewedLesson = {
    id: item.id as number,
    path: item.path,
    kind: item.kind,
    approach: item.approach,
    reason: item.reason,
    evidence: item.evidence,
    share: item.share,
    status: item.status,
  };
  if (typeof item.at === 'number' && Number.isSafeInteger(item.at) && item.at > 0) {
    lesson.at = item.at;
  }
  return lesson;
}

export function saveDecision(
  base: string,
  runtime: Runtime,
  input: DecisionInput,
): Promise<{ id: number; lessons: ReviewedLesson[] }> {
  const env: NodeJS.ProcessEnv = {
    HOME: homedir(), CMEM_REPO_HOME: base, CLAUDE_MEM_DATA_DIR: paths.dataDir(), PATH: '/usr/bin:/bin',
  };
  if (process.env.CLAUDE_MEM_EXCLUDED_PROJECTS !== undefined) {
    env.CLAUDE_MEM_EXCLUDED_PROJECTS = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS;
  }
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Error('Decision unavailable'));
    const child = execFile(runtime.python, ['-I', '-B', runtime.script, 'deepwiki', 'decision', '--viewer'], {
      cwd: base, timeout: 3000, maxBuffer: 65536, killSignal: 'SIGKILL', env,
    }, (error, out) => {
      if (error) {
        const exitCode: unknown = (error as { code?: unknown }).code;
        if (exitCode === 2) {
          try {
            const parsed = JSON.parse(out);
            if (parsed?.error === 'invalid_decision_text' || parsed?.error === 'file_not_indexed') {
              return reject(new DecisionValidationError(parsed.error));
            }
          } catch { /* fall through */ }
        }
        return failed();
      }
      try {
        const parsed = JSON.parse(out);
        if (!Number.isSafeInteger(parsed?.id) || parsed.id <= 0 || !Array.isArray(parsed?.lessons) || parsed.lessons.length > 24) {
          return failed();
        }
        const lessons: ReviewedLesson[] = [];
        for (const row of parsed.lessons) {
          const clean = parseLesson(row);
          if (!clean) return failed();
          lessons.push(clean);
        }
        resolve({ id: parsed.id, lessons });
      } catch { failed(); }
    });
    child.stdin?.on('error', failed);
    child.stdin?.end(JSON.stringify(input));
  });
}
