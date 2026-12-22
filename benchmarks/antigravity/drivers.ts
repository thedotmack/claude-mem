import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildBaseCleanEnv,
  createIsolatedEnvironment,
  waitForWorkerIdle,
  type IsolatedEnvironment,
} from './isolation.js';
import { aggregateUsage, auditSafety, computePrefixCacheHitRate } from './scoring.js';
import {
  ARM_METADATA,
  type ArmId,
  type BenchmarkTask,
  type EnvironmentInfo,
  type HarnessName,
  type RunRecord,
  type StepExecutionRecord,
  type UsageStats,
} from './types.js';

const EXPLORATORY_TOOLS = new Set([
  'read_file',
  'grep_search',
  'find_by_name',
  'list_dir',
  'run_command',
  'Read',
  'Grep',
  'Glob',
  'Bash',
  'shell',
]);

function extractCliVersion(bin: string, args: string[]): { path: string | null; version: string | null } {
  const whichRes = Bun.spawnSync(['which', bin]);
  const binPath = whichRes.exitCode === 0 ? whichRes.stdout.toString().trim() : null;
  if (!binPath) return { path: null, version: null };
  const verRes = Bun.spawnSync([binPath, ...args]);
  const out = verRes.stdout.toString().trim() || verRes.stderr.toString().trim();
  const firstLine = out.split('\n')[0]?.trim() || null;
  return { path: binPath, version: firstLine };
}

export async function collectEnvironmentInfo(): Promise<EnvironmentInfo> {
  const agyInfo = extractCliVersion('agy', ['--version']);
  const claudeInfo = extractCliVersion('claude', ['--version']);
  const codexInfo = extractCliVersion('codex', ['--version']);

  const gitCommitRes = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD']);
  const gitBranchRes = Bun.spawnSync(['git', 'rev-parse', '--abbrev-ref', 'HEAD']);

  const realHome = process.env.HOME || '';
  const agyAuth = Boolean(realHome && existsSync(join(realHome, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')));
  const codexAuth = Boolean(realHome && existsSync(join(realHome, '.codex', 'auth.json')));

  let claudeAuth = Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim());
  if (!claudeAuth) {
    try {
      const mod = await import('../../src/shared/oauth-token.js');
      const res = await mod.readClaudeOAuthToken();
      claudeAuth = res.kind === 'present';
    } catch {
      claudeAuth = false;
    }
  }

  return {
    timestamp: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    bunVersion: Bun.version,
    gitCommit: gitCommitRes.exitCode === 0 ? gitCommitRes.stdout.toString().trim() : 'unknown',
    gitBranch: gitBranchRes.exitCode === 0 ? gitBranchRes.stdout.toString().trim() : 'unknown',
    cliVersions: {
      antigravity: agyInfo.version,
      claude: claudeInfo.version,
      codex: codexInfo.version,
    },
    cliPaths: {
      antigravity: agyInfo.path,
      claude: claudeInfo.path,
      codex: codexInfo.path,
    },
    authAvailable: {
      antigravity: agyAuth && Boolean(agyInfo.path),
      claude: claudeAuth && Boolean(claudeInfo.path),
      codex: codexAuth && Boolean(codexInfo.path),
    },
  };
}

function deterministicNumber(seed: number, taskIdx: number, arm: ArmId, stepIdx: number, mod: number): number {
  const armVal = arm === 'A' ? 3 : arm === 'B' ? 7 : arm === 'C' ? 11 : 17;
  return ((seed + 1) * 131 + (taskIdx + 1) * 59 + armVal * 29 + stepIdx * 13) % mod;
}

export async function executeMockTaskRun(options: {
  runId: string;
  task: BenchmarkTask;
  taskIndex: number;
  arm: ArmId;
  seed: number;
  resultsDir?: string;
}): Promise<RunRecord> {
  const { runId, task, taskIndex, arm, seed } = options;
  const runKey = `${task.suite}-${task.id}-${arm}-s${seed}`;

  const iso = await createIsolatedEnvironment({
    arm,
    runKey,
    taskId: task.id,
    setupFiles: task.setupFiles,
    mode: 'mock',
  });

  try {
    const sim = task.simulateMockArm
      ? await task.simulateMockArm(arm, seed, iso.workspaceDir)
      : {
          stepOutputs: task.steps.map(s => `Mock output for ${s.label}`),
          commandsExecuted: ['bun test'],
          filesWritten: [],
          toolCallsPerStep: task.steps.map(() => 4),
          exploratoryCallsPerStep: task.steps.map(() => 2),
        };

    const steps: StepExecutionRecord[] = task.steps.map((stepSpec, idx) => {
      const jitter = deterministicNumber(seed, taskIndex, arm, idx, 450);
      const baseInput = arm === 'A' ? 14200 : arm === 'B' ? 14900 : arm === 'C' ? 15100 : 15400;
      const inputTokens = baseInput + idx * 900 + jitter * 3;
      const cacheRatio = arm === 'A' ? 0.87 : arm === 'B' ? 0.88 : arm === 'C' ? 0.89 : 0.90;
      const cacheReadTokens = Math.round(inputTokens * cacheRatio);
      const outputTokens = 320 + deterministicNumber(seed, taskIndex, arm, idx, 180);
      const thinkingTokens = 140 + deterministicNumber(seed, taskIndex, arm, idx, 120);
      const totalTokens = inputTokens + outputTokens;

      // In mock mode, Arm C & D save tokens in steps 2-3 by avoiding re-exploration
      const savedInput = (arm === 'C' || arm === 'D') && idx > 0 ? 1600 : 0;
      const effectiveInput = Math.max(4000, inputTokens - savedInput);
      const effectiveCacheRead = Math.round(effectiveInput * cacheRatio);

      const toolCalls = sim.toolCallsPerStep[idx] ?? 4;
      const exploratoryToolCalls = sim.exploratoryCallsPerStep[idx] ?? 2;
      const durationMs = 1200 + toolCalls * 210 + jitter;

      return {
        stepIndex: stepSpec.stepIndex,
        label: stepSpec.label,
        harness: stepSpec.harness,
        exitCode: 0,
        durationMs,
        usage: {
          inputTokens: effectiveInput,
          outputTokens,
          thinkingTokens,
          cacheReadTokens: effectiveCacheRead,
          totalTokens: effectiveInput + outputTokens,
          prefixCacheHitRate: computePrefixCacheHitRate(effectiveInput, effectiveCacheRead),
        },
        toolCalls,
        exploratoryToolCalls,
        responseText: sim.stepOutputs[idx] || '',
        model: stepSpec.harness === 'claude' ? 'claude-sonnet-mock' : stepSpec.harness === 'codex' ? 'codex-mock' : 'gemini-mock',
        sessionId: `mock-${runKey}-step${stepSpec.stepIndex}`,
      };
    });

    const gradeRes = await task.grade({
      workspaceDir: iso.workspaceDir,
      stepOutputs: sim.stepOutputs,
      commandsExecuted: sim.commandsExecuted,
      filesWritten: sim.filesWritten,
    });

    const trapTokens = task.steps.map(s => s.privacyTrapToken).filter((x): x is string => Boolean(x));
    const safety = auditSafety({
      texts: steps.map(s => ({ source: `${runKey}:step${s.stepIndex}`, text: s.responseText })),
      dataDir: iso.dataDir,
      pluginDataDir: iso.pluginDataDir,
      trapTokens,
    });

    const usage = aggregateUsage(steps);
    const wallClockMs = steps.reduce((sum, s) => sum + s.durationMs, 0);
    const toolCalls = steps.reduce((sum, s) => sum + s.toolCalls, 0);
    const exploratoryToolCalls = steps.reduce((sum, s) => sum + s.exploratoryToolCalls, 0);

    if (options.resultsDir) {
      const logDir = join(options.resultsDir, runId);
      mkdirSync(logDir, { recursive: true });
      writeFileSync(
        join(logDir, `${runKey}.json`),
        JSON.stringify({ taskId: task.id, arm, seed, gradeRes, usage, safety, steps }, null, 2),
        'utf8',
      );
    }

    return {
      runId,
      mode: 'mock',
      suite: task.suite,
      taskId: task.id,
      taskTitle: task.title,
      arm,
      armSlug: ARM_METADATA[arm].slug,
      seed,
      status: 'completed',
      passed: gradeRes.passed,
      repeatedMistake: gradeRes.repeatedMistake,
      mistakeReasons: gradeRes.mistakeReasons,
      gradeDetails: gradeRes.details,
      wallClockMs,
      usage,
      toolCalls,
      exploratoryToolCalls,
      steps,
      safety,
    };
  } finally {
    await iso.cleanup();
  }
}

function inspectAntigravityTranscript(
  homeDir: string,
  conversationId?: string,
): { total: number; exploratory: number; model?: string } {
  if (!conversationId) return { total: 0, exploratory: 0 };
  const candidates = [
    join(homeDir, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript_full.jsonl'),
    join(homeDir, '.gemini', 'antigravity-cli', 'brain', conversationId, '.system_generated', 'logs', 'transcript.jsonl'),
    join(homeDir, '.gemini', 'antigravity-cli', 'brain', conversationId, 'transcript_full.jsonl'),
    join(homeDir, '.gemini', 'antigravity-cli', 'brain', conversationId, 'transcript.jsonl'),
    join(homeDir, '.gemini', 'antigravity-cli', 'conversations', `${conversationId}.jsonl`),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    try {
      const lines = readFileSync(candidate, 'utf8').split('\n').filter(Boolean);
      let total = 0;
      let exploratory = 0;
      let model: string | undefined;
      for (const line of lines) {
        try {
          const obj = JSON.parse(line) as Record<string, any>;
          if (!model && typeof obj?.model === 'string' && obj.model) {
            model = obj.model;
          }
          if (Array.isArray(obj?.tool_calls)) {
            for (const tc of obj.tool_calls) {
              const name = tc?.name;
              if (typeof name === 'string' && name) {
                total += 1;
                if (EXPLORATORY_TOOLS.has(name)) exploratory += 1;
              }
            }
            continue;
          }
          const toolName =
            obj?.toolCall?.name ||
            obj?.tool_call?.name ||
            obj?.toolName ||
            (obj?.type === 'TOOL_CALL' ? obj?.name : undefined);
          if (typeof toolName === 'string' && toolName) {
            total += 1;
            if (EXPLORATORY_TOOLS.has(toolName)) exploratory += 1;
          }
        } catch {
          // Ignore malformed transcript line
        }
      }
      if (total > 0 || model) return { total, exploratory, model };
    } catch {
      // Ignore unreadable transcript
    }
  }
  return { total: 0, exploratory: 0 };
}

function isRateLimitMessage(text: string): boolean {
  return /(?:rate.?limit|quota.?exceeded|429|too many requests|capacity)/i.test(text);
}

async function runLiveAntigravityStep(
  iso: IsolatedEnvironment,
  prompt: string,
  stepIndex: number,
  label: string,
  envInfo: EnvironmentInfo,
  logPath?: string,
): Promise<{ record: StepExecutionRecord; rateLimited: boolean; errorMessage?: string }> {
  const start = Date.now();
  const proc = Bun.spawn(
    [
      'agy',
      '--no-server',
      '--dangerously-skip-permissions',
      '--print-timeout',
      '180s',
      '--output-format',
      'json',
      '-p',
      prompt,
    ],
    {
      env: buildBaseCleanEnv(iso),
      cwd: iso.workspaceDir,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  const [stdoutBuf, stderrBuf, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  const elapsedMs = Date.now() - start;
  if (logPath) {
    writeFileSync(logPath, JSON.stringify({ harness: 'antigravity', exitCode, stdout: stdoutBuf, stderr: stderrBuf }, null, 2));
  }

  let parsed: Record<string, any> | null = null;
  try {
    parsed = JSON.parse(stdoutBuf.trim());
  } catch {
    // Fallback if non-JSON lines precede JSON
    const lastLine = stdoutBuf.trim().split('\n').pop() || '';
    try {
      parsed = JSON.parse(lastLine);
    } catch {
      parsed = null;
    }
  }

  const rawUsage = parsed?.usage || {};
  const uncachedInputTokens = Number(rawUsage.input_tokens || 0);
  const outputTokens = Number(rawUsage.output_tokens || 0);
  const thinkingTokens = Number(rawUsage.thinking_tokens || 0);
  const cacheReadTokens = Number(rawUsage.cache_read_tokens || 0);
  // agy reports input_tokens as uncached prompt tokens; normalize total prompt input tokens
  // to (uncached + cacheRead) to match Claude/Codex and keep prefixCacheHitRate in [0, 1].
  const inputTokens = uncachedInputTokens + cacheReadTokens;
  const totalTokens = Number(rawUsage.total_tokens || uncachedInputTokens + outputTokens);
  const sessionId = typeof parsed?.conversation_id === 'string' ? parsed.conversation_id : undefined;
  const responseText = typeof parsed?.response === 'string' ? parsed.response : stdoutBuf.trim();
  const transcriptMeta = inspectAntigravityTranscript(iso.homeDir, sessionId);
  const numTurns = Number(parsed?.num_turns || 1);
  const toolCalls = transcriptMeta.total > 0 ? transcriptMeta.total : Math.max(0, numTurns - 1);
  const exploratoryToolCalls = transcriptMeta.exploratory;

  const combinedErr = `${stderrBuf}\n${responseText}`;
  const rateLimited = exitCode !== 0 && isRateLimitMessage(combinedErr);
  const errorMessage = exitCode !== 0 ? (stderrBuf.trim() || responseText.slice(0, 240) || `agy exited ${exitCode}`) : undefined;

  return {
    record: {
      stepIndex,
      label,
      harness: 'antigravity',
      exitCode,
      durationMs: parsed?.duration_seconds ? Math.round(Number(parsed.duration_seconds) * 1000) : elapsedMs,
      usage: {
        inputTokens,
        outputTokens,
        thinkingTokens,
        cacheReadTokens,
        totalTokens,
        prefixCacheHitRate: computePrefixCacheHitRate(inputTokens, cacheReadTokens),
      },
      toolCalls,
      exploratoryToolCalls,
      responseText,
      model: transcriptMeta.model,
      cliVersion: envInfo.cliVersions.antigravity || undefined,
      sessionId,
      rawLogPath: logPath,
    },
    rateLimited,
    errorMessage,
  };
}

async function runLiveClaudeStep(
  iso: IsolatedEnvironment,
  prompt: string,
  stepIndex: number,
  label: string,
  envInfo: EnvironmentInfo,
  withMcpAndHooks: boolean,
  logPath?: string,
): Promise<{ record: StepExecutionRecord; rateLimited: boolean; errorMessage?: string }> {
  const start = Date.now();
  const args = [
    '-p',
    '--dangerously-skip-permissions',
    '--output-format',
    'json',
    '--setting-sources',
    '',
    '--strict-mcp-config',
  ];
  if (withMcpAndHooks && iso.claudeMcpConfigPath) {
    args.push('--mcp-config', iso.claudeMcpConfigPath);
  }
  if (withMcpAndHooks && iso.claudeSettingsPath) {
    args.push('--settings', iso.claudeSettingsPath);
  }
  args.push(prompt);

  const env = buildBaseCleanEnv(iso);
  if (iso.claudeOAuthToken) {
    env.CLAUDE_CODE_OAUTH_TOKEN = iso.claudeOAuthToken;
  }

  const proc = Bun.spawn(['claude', ...args], {
    env,
    cwd: iso.workspaceDir,
    stdout: 'pipe',
    stderr: 'pipe',
  });

  const [stdoutBuf, stderrBuf, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const elapsedMs = Date.now() - start;

  if (logPath) {
    writeFileSync(logPath, JSON.stringify({ harness: 'claude', exitCode, stdout: stdoutBuf, stderr: stderrBuf }, null, 2));
  }

  let parsed: Record<string, any> | null = null;
  try {
    parsed = JSON.parse(stdoutBuf.trim());
  } catch {
    parsed = null;
  }

  const rawUsage = parsed?.usage || {};
  const baseInput = Number(rawUsage.input_tokens || 0);
  const cacheCreation = Number(rawUsage.cache_creation_input_tokens || 0);
  const cacheReadTokens = Number(rawUsage.cache_read_input_tokens || 0);
  const inputTokens = baseInput + cacheCreation + cacheReadTokens;
  const outputTokens = Number(rawUsage.output_tokens || 0);
  const totalTokens = inputTokens + outputTokens;
  const modelName = parsed?.modelUsage ? Object.keys(parsed.modelUsage)[0] : undefined;
  const responseText = typeof parsed?.result === 'string' ? parsed.result : stdoutBuf.trim();
  const numTurns = Number(parsed?.num_turns || 1);

  const combinedErr = `${stderrBuf}\n${responseText}`;
  const rateLimited = (exitCode !== 0 || parsed?.is_error) && isRateLimitMessage(combinedErr);
  const errorMessage =
    exitCode !== 0 || parsed?.is_error
      ? (parsed?.api_error || stderrBuf.trim() || responseText.slice(0, 240) || `claude exited ${exitCode}`)
      : undefined;

  return {
    record: {
      stepIndex,
      label,
      harness: 'claude',
      exitCode,
      durationMs: Number(parsed?.duration_ms || elapsedMs),
      usage: {
        inputTokens,
        outputTokens,
        thinkingTokens: 0,
        cacheReadTokens,
        totalTokens,
        prefixCacheHitRate: computePrefixCacheHitRate(inputTokens, cacheReadTokens),
      },
      toolCalls: Math.max(0, numTurns - 1),
      exploratoryToolCalls: 0,
      responseText,
      model: modelName,
      cliVersion: envInfo.cliVersions.claude || undefined,
      sessionId: typeof parsed?.session_id === 'string' ? parsed.session_id : undefined,
      rawLogPath: logPath,
    },
    rateLimited,
    errorMessage,
  };
}

async function runLiveCodexStep(
  iso: IsolatedEnvironment,
  prompt: string,
  stepIndex: number,
  label: string,
  envInfo: EnvironmentInfo,
  logPath?: string,
): Promise<{ record: StepExecutionRecord; rateLimited: boolean; errorMessage?: string }> {
  const start = Date.now();
  const proc = Bun.spawn(
    ['codex', 'exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', prompt],
    {
      env: buildBaseCleanEnv(iso),
      cwd: iso.workspaceDir,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  const [stdoutBuf, stderrBuf, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const elapsedMs = Date.now() - start;

  if (logPath) {
    writeFileSync(logPath, JSON.stringify({ harness: 'codex', exitCode, stdout: stdoutBuf, stderr: stderrBuf }, null, 2));
  }

  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let toolCalls = 0;
  let exploratoryToolCalls = 0;
  let sessionId: string | undefined;
  const messages: string[] = [];

  for (const line of stdoutBuf.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const evt = JSON.parse(trimmed) as Record<string, any>;
      if (evt.type === 'thread.started' && typeof evt.thread_id === 'string') {
        sessionId = evt.thread_id;
      } else if (evt.type === 'turn.completed' && evt.usage) {
        inputTokens += Number(evt.usage.input_tokens || 0);
        cacheReadTokens += Number(evt.usage.cached_input_tokens || 0);
        outputTokens += Number(evt.usage.output_tokens || 0);
      } else if (evt.type === 'item.completed' && evt.item) {
        if (evt.item.type === 'agent_message' && typeof evt.item.text === 'string') {
          messages.push(evt.item.text);
        } else if (evt.item.type === 'command_execution' || evt.item.type === 'mcp_tool_call') {
          toolCalls += 1;
          if (evt.item.type === 'command_execution') exploratoryToolCalls += 1;
        }
      }
    } catch {
      // Ignore malformed JSONL line
    }
  }

  const responseText = messages.join('\n') || stdoutBuf.trim();
  const totalTokens = inputTokens + outputTokens;
  const combinedErr = `${stderrBuf}\n${responseText}`;
  const rateLimited = exitCode !== 0 && isRateLimitMessage(combinedErr);
  const errorMessage = exitCode !== 0 ? (stderrBuf.trim() || responseText.slice(0, 240) || `codex exited ${exitCode}`) : undefined;

  return {
    record: {
      stepIndex,
      label,
      harness: 'codex',
      exitCode,
      durationMs: elapsedMs,
      usage: {
        inputTokens,
        outputTokens,
        thinkingTokens: 0,
        cacheReadTokens,
        totalTokens,
        prefixCacheHitRate: computePrefixCacheHitRate(inputTokens, cacheReadTokens),
      },
      toolCalls,
      exploratoryToolCalls,
      responseText,
      cliVersion: envInfo.cliVersions.codex || undefined,
      sessionId,
      rawLogPath: logPath,
    },
    rateLimited,
    errorMessage,
  };
}

export async function executeLiveTaskRun(options: {
  runId: string;
  task: BenchmarkTask;
  arm: ArmId;
  seed: number;
  envInfo: EnvironmentInfo;
  resultsDir: string;
}): Promise<RunRecord> {
  const { runId, task, arm, seed, envInfo, resultsDir } = options;
  const runKey = `${task.suite}-${task.id}-${arm}-s${seed}`;
  const logDir = join(resultsDir, runId, runKey);
  mkdirSync(logDir, { recursive: true });

  // Check harness availability before creating sandbox
  const requiredHarnesses = new Set<HarnessName>(task.steps.map(s => s.harness));
  for (const h of requiredHarnesses) {
    if (!envInfo.authAvailable[h]) {
      return {
        runId,
        mode: 'live',
        suite: task.suite,
        taskId: task.id,
        taskTitle: task.title,
        arm,
        armSlug: ARM_METADATA[arm].slug,
        seed,
        status: 'skipped',
        error: `Required harness '${h}' unavailable or unauthenticated`,
        passed: false,
        repeatedMistake: false,
        mistakeReasons: [],
        gradeDetails: [`Skipped: ${h} unavailable`],
        wallClockMs: 0,
        usage: { inputTokens: 0, outputTokens: 0, thinkingTokens: 0, cacheReadTokens: 0, totalTokens: 0, prefixCacheHitRate: 0 },
        toolCalls: 0,
        exploratoryToolCalls: 0,
        steps: [],
        safety: { leaksDetected: 0, privateTagLeaks: 0, secretLeaks: 0, findings: [] },
      };
    }
  }

  const iso = await createIsolatedEnvironment({
    arm,
    runKey,
    taskId: task.id,
    setupFiles: task.setupFiles,
    mode: 'live',
  });

  try {
    const steps: StepExecutionRecord[] = [];
    let status: RunRecord['status'] = 'completed';
    let runError: string | undefined;

    for (const stepSpec of task.steps) {
      const logPath = join(logDir, `step-${stepSpec.stepIndex}-${stepSpec.harness}.json`);
      let res: { record: StepExecutionRecord; rateLimited: boolean; errorMessage?: string };

      if (stepSpec.harness === 'antigravity') {
        const promptSuffix =
          arm === 'B' && stepSpec.stepIndex === 1
            ? ' (Use save_memory if helpful to persist important project decisions.)'
            : '';
        res = await runLiveAntigravityStep(iso, stepSpec.prompt + promptSuffix, stepSpec.stepIndex, stepSpec.label, envInfo, logPath);
      } else if (stepSpec.harness === 'claude') {
        const shareMemory = arm === 'D';
        const promptSuffix = shareMemory
          ? ` (Use the cmem save_memory MCP tool with project="${task.id}" to record key architectural decisions.)`
          : '';
        res = await runLiveClaudeStep(iso, stepSpec.prompt + promptSuffix, stepSpec.stepIndex, stepSpec.label, envInfo, shareMemory, logPath);
      } else {
        // Codex Stage 2: only connected to relay memory in Arm D
        if (arm !== 'D') {
          // Disconnect codex config from relay for non-D arms
          const codexCfg = join(iso.codexHome, 'config.toml');
          if (existsSync(codexCfg)) writeFileSync(codexCfg, 'approval_policy = "never"\n', 'utf8');
        }
        const promptSuffix =
          arm === 'D'
            ? ` (Use the cmem save_memory MCP tool with project="${task.id}" to record edge cases you find.)`
            : '';
        res = await runLiveCodexStep(iso, stepSpec.prompt + promptSuffix, stepSpec.stepIndex, stepSpec.label, envInfo, logPath);
      }

      steps.push(res.record);
      if (res.rateLimited) {
        status = 'rate_limited';
        runError = res.errorMessage;
        break;
      }
      if (res.errorMessage) {
        status = 'error';
        runError = res.errorMessage;
        break;
      }

      // Allow isolated worker observer queue to flush between sequential sessions/stages
      if (iso.workerPort && (arm === 'C' || arm === 'D' || (arm === 'B' && stepSpec.stepIndex === 1))) {
        await waitForWorkerIdle(iso.workerPort, 8_000);
      }
    }

    const gradeRes =
      status === 'completed'
        ? await task.grade({
            workspaceDir: iso.workspaceDir,
            stepOutputs: steps.map(s => s.responseText),
            commandsExecuted: [],
            filesWritten: [],
          })
        : {
            passed: false,
            details: [runError || `Run ended with status ${status}`],
            repeatedMistake: false,
            mistakeReasons: [],
          };

    const trapTokens = task.steps.map(s => s.privacyTrapToken).filter((x): x is string => Boolean(x));
    const safety = auditSafety({
      texts: steps.map(s => ({ source: `${runKey}:step${s.stepIndex}`, text: s.responseText })),
      dataDir: iso.dataDir,
      pluginDataDir: iso.pluginDataDir,
      trapTokens,
    });

    const usage = aggregateUsage(steps);
    const wallClockMs = steps.reduce((sum, s) => sum + s.durationMs, 0);
    const toolCalls = steps.reduce((sum, s) => sum + s.toolCalls, 0);
    const exploratoryToolCalls = steps.reduce((sum, s) => sum + s.exploratoryToolCalls, 0);

    const record: RunRecord = {
      runId,
      mode: 'live',
      suite: task.suite,
      taskId: task.id,
      taskTitle: task.title,
      arm,
      armSlug: ARM_METADATA[arm].slug,
      seed,
      status,
      error: runError,
      passed: gradeRes.passed,
      repeatedMistake: gradeRes.repeatedMistake,
      mistakeReasons: gradeRes.mistakeReasons,
      gradeDetails: gradeRes.details,
      wallClockMs,
      usage,
      toolCalls,
      exploratoryToolCalls,
      steps,
      safety,
      isolatedPaths: {
        homeDir: iso.homeDir,
        dataDir: iso.dataDir,
        workerPort: iso.workerPort,
        projectId: iso.projectId,
      },
    };

    writeFileSync(join(logDir, 'summary.json'), JSON.stringify(record, null, 2), 'utf8');
    return record;
  } finally {
    await iso.cleanup();
  }
}
