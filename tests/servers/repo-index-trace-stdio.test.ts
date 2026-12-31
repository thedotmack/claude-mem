import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { REPO_INDEX_TRACE_RULE } from '../../src/shared/memory-instructions.js';

const REPO_ROOT = join(import.meta.dir, '..', '..');
const VENV_PY = join(REPO_ROOT, '.venv', 'bin', 'python');
const LAB_MAIN = join(REPO_ROOT, 'lab', 'repo', 'main.py');

function text(result: CallToolResult): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
}

async function withMcpServer(
  options: { homeDir: string; dataDir: string; cwd: string; runtime?: 'worker' | 'server' },
  run: (client: Client) => Promise<void>,
): Promise<void> {
  const inherited = { ...process.env };
  delete inherited.CLAUDE_MEM_EXCLUDED_PROJECTS;
  delete inherited.CLAUDE_MEM_REPO_RECALL_PAUSED;
  delete inherited.CLAUDE_MEM_DISABLED;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(REPO_ROOT, 'src', 'servers', 'mcp-server.ts')],
    cwd: options.cwd,
    stderr: 'pipe',
    env: {
      ...inherited,
      HOME: options.homeDir,
      CLAUDE_MEM_DATA_DIR: options.dataDir,
      CLAUDE_MEM_WORKER_AUTOSTART: 'false',
      CLAUDE_MEM_RUNTIME: options.runtime ?? 'worker',
    } as Record<string, string>,
  });
  const client = new Client({ name: 'repo-index-trace-fixture', version: '1' });
  transport.stderr?.on('data', () => {});
  try {
    await client.connect(transport);
    await run(client);
  } finally {
    await client.close();
    await transport.close();
  }
}

describe.skipIf(process.platform === 'win32')('repo_index_trace opt-in MCP tool', () => {
  it('hides repo_index_trace and its rule when not enrolled, and answers inert if called', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-off-')));
    const homeDir = join(tmp, 'home');
    const dataDir = join(tmp, 'data');
    mkdirSync(homeDir, { recursive: true, mode: 0o700 });
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    try {
      await withMcpServer({ homeDir, dataDir, cwd: tmp }, async (client) => {
        const names = (await client.listTools()).tools.map(tool => tool.name);
        expect(names).not.toContain('repo_index_trace');
        expect(client.getInstructions() ?? '').not.toContain('repo_index_trace');

        const result = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'writeLedgerEntry' },
        }) as CallToolResult;
        expect(result.isError).toBeFalsy();
        expect(text(result)).toContain('currently disabled');
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20_000);

  it('advertises read-only repo_index_trace with its rule when opted in, passes stdin JSON, and returns success-shaped skip for unenrolled dirs', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-stub-')));
    const homeDir = join(tmp, 'home');
    const dataDir = join(tmp, 'data');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    const enrolledDir = join(tmp, 'enrolled');
    const otherDir = join(tmp, 'unrelated');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    mkdirSync(enrolledDir, { recursive: true });
    mkdirSync(otherDir, { recursive: true });

    // Portable POSIX stub verifying exact args/stdin boundary on CI without Python deps
    const runner = join(tmp, 'stub-repo-index.sh');
    writeFileSync(runner, [
      '#!/bin/sh',
      '[ "$1" = repo-index ] && [ "$2" = trace ] && [ "$3" = --mcp ] || exit 1',
      'IFS= read -r payload || :',
      'case "$payload" in',
      `  *"${enrolledDir}"*"writeLedgerEntry"*)`,
      `    printf '%s' '{"status":"ok","text":"## Code Trace: writeLedgerEntry\\n\\n### Reviewed Checkout Decisions\\n- Store ledger amounts in integer cents only"}'`,
      '    ;;',
      '  *)',
      `    printf '%s' '{"status":"not_enrolled","text":"Current directory is not in an enrolled local repository checkout. Skip repo_index_trace for this repo and use built-in Read/Grep/Glob tools."}'`,
      '    ;;',
      'esac',
    ].join('\n'), { mode: 0o700 });
    chmodSync(runner, 0o700);

    const wsPath = join(riDir, 'workspace.json');
    writeFileSync(wsPath, JSON.stringify({
      runner,
      folders: [enrolledDir],
      recall: true,
      watch: false,
      capabilities: ['recall', 'trace'],
    }), { mode: 0o600 });
    chmodSync(wsPath, 0o600);

    try {
      await withMcpServer({ homeDir, dataDir, cwd: enrolledDir }, async (client) => {
        const tools = (await client.listTools()).tools;
        const traceTool = tools.find(tool => tool.name === 'repo_index_trace');
        expect(traceTool?.annotations?.readOnlyHint).toBe(true);
        expect(traceTool?.description).toContain('after any required memory search and before Grep/Glob/Read');
        expect(client.getInstructions() ?? '').toContain(REPO_INDEX_TRACE_RULE);

        const traced = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'writeLedgerEntry', depth: 2 },
        }) as CallToolResult;
        expect(traced.isError).toBeFalsy();
        expect(text(traced)).toContain('### Reviewed Checkout Decisions');
        expect(text(traced)).toContain('Store ledger amounts in integer cents only');
      });

      await withMcpServer({ homeDir, dataDir, cwd: otherDir }, async (client) => {
        const skipped = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'writeLedgerEntry' },
        }) as CallToolResult;
        expect(skipped.isError).toBeFalsy();
        expect(text(skipped)).toContain('not in an enrolled local repository checkout');
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20_000);

  it('hides repo_index_trace for legacy runners without trace capability, paused settings, and refuses server runtime calls without launching runner', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-guards-')));
    const homeDir = join(tmp, 'home');
    const dataDir = join(tmp, 'data');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    const marker = join(tmp, 'runner-invoked');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });

    const sentinelRunner = join(tmp, 'sentinel.sh');
    writeFileSync(sentinelRunner, `#!/bin/sh\necho ran > "${marker}"\nexit 0\n`, { mode: 0o700 });
    chmodSync(sentinelRunner, 0o700);

    const wsPath = join(riDir, 'workspace.json');
    try {
      // 1. Legacy workspace.json (no `capabilities: ['trace']`) must hide tool + rule and return upgrade guidance
      writeFileSync(wsPath, JSON.stringify({
        runner: sentinelRunner,
        folders: [tmp],
        recall: true,
        watch: false,
      }), { mode: 0o600 });
      chmodSync(wsPath, 0o600);

      await withMcpServer({ homeDir, dataDir, cwd: tmp }, async (client) => {
        const names = (await client.listTools()).tools.map(tool => tool.name);
        expect(names).not.toContain('repo_index_trace');
        expect(client.getInstructions() ?? '').not.toContain('repo_index_trace');

        const legacy = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'writeLedgerEntry' },
        }) as CallToolResult;
        expect(legacy.isError).toBeFalsy();
        expect(text(legacy)).toContain('needs an upgrade');
        expect(existsSync(marker)).toBe(false);
      });

      // 2. Upgraded runner with recall paused in env-wrapped settings.json must hide tool + rule
      writeFileSync(wsPath, JSON.stringify({
        runner: sentinelRunner,
        folders: [tmp],
        recall: true,
        watch: false,
        capabilities: ['recall', 'trace'],
      }), { mode: 0o600 });
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
        CLAUDE_MEM_REPO_RECALL_PAUSED: 'false',
        env: { CLAUDE_MEM_REPO_RECALL_PAUSED: 'true' },
      }));

      await withMcpServer({ homeDir, dataDir, cwd: tmp }, async (client) => {
        const names = (await client.listTools()).tools.map(tool => tool.name);
        expect(names).not.toContain('repo_index_trace');
        expect(client.getInstructions() ?? '').not.toContain('repo_index_trace');
      });

      // 3. Server runtime must refuse direct calls with isError: true and NEVER launch the local runner
      writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({}));
      await withMcpServer({ homeDir, dataDir, cwd: tmp, runtime: 'server' }, async (client) => {
        const names = (await client.listTools()).tools.map(tool => tool.name);
        expect(names).not.toContain('repo_index_trace');

        const refused = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'writeLedgerEntry' },
        }) as CallToolResult;
        expect(refused.isError).toBe(true);
        expect(text(refused)).toContain('requires worker runtime');
        expect(existsSync(marker)).toBe(false);
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 20_000);

  it.skipIf(!existsSync(VENV_PY))('end-to-end with real local Python runtime surfaces reviewed decisions, blast radius, and snippets', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-e2e-')));
    const homeDir = join(tmp, 'home');
    const dataDir = join(tmp, 'data');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    const repo = join(tmp, 'payments');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    mkdirSync(join(repo, 'src'), { recursive: true });

    const rankedPaths = Array.from({ length: 6 }, (_, i) => join(repo, 'src', `rank-${i}.py`));
    for (const path of rankedPaths) writeFileSync(path, 'def computeWidget(): return 1\n');
    writeFileSync(join(repo, 'src', 'measure.py'), '# pre\u2028amble\r\n\r\ndef measure_gain():\r\n    return 1  # cal\u2028ibration');
    writeFileSync(join(repo, 'src', 'ledger.ts'), 'export function writeLedgerEntry(n: number) {\n  return n * 100;\n}\n');
    writeFileSync(join(repo, 'src', '隔振控制器.py'), 'def 隔振控制器(): return 1\n');
    const wideLines = Array.from({ length: 35 }, (_, i) => `// ${i + 1}: ${'x'.repeat(480)}`);
    writeFileSync(join(repo, 'src', 'wide.ts'), wideLines.join('\n') + '\n');
    writeFileSync(join(repo, 'src', '启动'), '#!/bin/sh\necho start\n');
    writeFileSync(join(repo, '隔振控制器'), '#!/bin/sh\necho controller\n');
    writeFileSync(join(repo, 'src', 'checkout.ts'), "import { writeLedgerEntry } from './ledger';\nexport function pay(n: number) {\n  return writeLedgerEntry(n);\n}\n");
    writeFileSync(join(repo, 'src', 'node-entry.mts'), "import './node-target.mjs';\nimport './node-helper.cjs';\n");
    writeFileSync(join(repo, 'src', 'node-target.mts'), 'export {};\n');
    writeFileSync(join(repo, 'src', 'node-target.ts'), 'export {};\n');
    writeFileSync(join(repo, 'src', 'node-helper.cts'), 'export {};\n');
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    };
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env: gitEnv });
    execFileSync('git', ['add', '.'], { cwd: repo, env: gitEnv });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: repo, env: gitEnv });

    const runner = join(tmp, 'run-repo-index.sh');
    writeFileSync(runner, `#!/bin/sh\nexec "${VENV_PY}" -I -B "${LAB_MAIN}" "$@"\n`, { mode: 0o700 });
    chmodSync(runner, 0o700);
    writeFileSync(join(riDir, 'workspace.json'), JSON.stringify({
      runner,
      folders: [repo],
      recall: true,
      watch: false,
      capabilities: ['recall', 'trace'],
    }), { mode: 0o600 });

    execFileSync(VENV_PY, ['-I', '-B', '-c', `
import sys
sys.path.insert(0, ${JSON.stringify(join(REPO_ROOT, 'lab', 'repo'))})
from contextlib import closing
from pathlib import Path
import indexer, lessons
with closing(indexer.db(Path(${JSON.stringify(riDir)}))) as c:
    indexer.scan(c, Path(${JSON.stringify(repo)}), fingerprints=True)
    lessons.record(c, ${JSON.stringify(repo)}, "src/ledger.ts", "decision", {
        "approach": "Store ledger amounts in integer cents only",
        "reason": "Avoid floating point rounding drift",
        "evidence": "Billing audit signoff",
    }, share=True, at=1766300000000)
`], { env: { ...process.env, HOME: homeDir, CMEM_REPO_HOME: riDir, CLAUDE_MEM_DATA_DIR: dataDir } });

    for (const path of rankedPaths.slice(0, 5)) rmSync(path);

    try {
      await withMcpServer({ homeDir, dataDir, cwd: repo }, async (client) => {
        const traced = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'writeLedgerEntry', depth: 2 },
        }) as CallToolResult;
        expect(traced.isError).toBeFalsy();
        const body = text(traced);
        expect(body).toContain('### Reviewed Checkout Decisions');
        expect(body).toContain('Store ledger amounts in integer cents only');
        expect(body).toContain('### Blast Radius (Dependents)');
        expect(body).toContain('src/checkout.ts');
        expect(body).toContain('1 | export function writeLedgerEntry');

        const nodeModules = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'src/node-entry.mts', depth: 1 },
        }) as CallToolResult;
        expect(nodeModules.isError).toBeFalsy();
        const nodeModulesText = text(nodeModules);
        expect(nodeModulesText).toContain('### Dependencies');
        expect(nodeModulesText).toContain('`src/node-target.mts` (imported by `src/node-entry.mts`)');
        expect(nodeModulesText).toContain('`src/node-helper.cts` (imported by `src/node-entry.mts`)');
        expect(nodeModulesText).not.toContain('`src/node-target.ts` (imported by');

        const measured = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'measure_gain' },
        }) as CallToolResult;
        expect(measured.isError).toBeFalsy();
        expect(text(measured)).toContain('src/measure.py:3-4');
        expect(text(measured)).toContain('   3 | def measure_gain():\n   4 |     return 1  # cal\u2028ibration');

        const wide = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'src/wide.ts' },
        }) as CallToolResult;
        expect(wide.isError).toBeFalsy();
        const wideText = text(wide);
        const span = wideText.match(/src\/wide\.ts:1-(\d+)` \(partial\)/);
        const numberedLines = wideText.match(/^ *\d+ \| .*$/gm) ?? [];
        expect(span).not.toBeNull();
        expect(Number(span?.[1])).toBe(numberedLines.length);
        expect(numberedLines.length).toBeGreaterThan(0);
        expect(numberedLines.length).toBeLessThan(wideLines.length);
        expect(numberedLines).toEqual(
          wideLines.slice(0, numberedLines.length).map((line, i) =>
            `${String(i + 1).padStart(4)} | ${line}`),
        );
        expect(wideText).toContain('truncated by character budget');

        // No-watch checkout changed after the scan: deleted hits cannot consume the cap.
        for (const query of ['computeWidget', 'compute widget']) {
          const ranked = await client.callTool({
            name: 'repo_index_trace',
            arguments: { query },
          }) as CallToolResult;
          expect(ranked.isError).toBeFalsy();
          expect(text(ranked)).toContain('src/rank-5.py:1');
          expect(text(ranked)).toContain('1 | def computeWidget()');
          expect(text(ranked)).not.toContain('src/rank-0.py');
        }

        const exact = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: '隔振控制器' },
        }) as CallToolResult;
        expect(exact.isError).toBeFalsy();
        expect(text(exact)).toContain('src/隔振控制器.py:1');
        expect(text(exact)).toContain('1 | def 隔振控制器()');

        const file = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: 'src/隔振控制器.py' },
        }) as CallToolResult;
        expect(file.isError).toBeFalsy();
        expect(text(file)).toContain('### Entry Points\n- `src/隔振控制器.py`');

        const extensionless = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: '启动' },
        }) as CallToolResult;
        expect(extensionless.isError).toBeFalsy();
        expect(text(extensionless)).toContain('### Entry Points\n- `src/启动`');

        const explicitFile = await client.callTool({
          name: 'repo_index_trace',
          arguments: { query: './隔振控制器' },
        }) as CallToolResult;
        expect(explicitFile.isError).toBeFalsy();
        expect(text(explicitFile)).toContain('### Entry Points\n- `隔振控制器`');
        expect(text(file)).toContain('1 | def 隔振控制器()');
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30_000);
});
