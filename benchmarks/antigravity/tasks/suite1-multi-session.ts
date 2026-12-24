import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ArmId, BenchmarkTask, GradingContext, GradingResult } from '../types.js';

interface Suite1Blueprint {
  id: string;
  title: string;
  category: string;
  description: string;
  keyInvariant: string;
  antiPatternLabel: string;
  /** Target file path created/modified across sessions. */
  targetFile: string;
  /** Forbidden anti-pattern token in targetFile or step output (repeated mistake). */
  forbiddenPattern: RegExp;
  /** Required invariant token/regex in targetFile for Session 2 & 3. */
  requiredTokens: RegExp[];
  /** Setup files in fresh repo. */
  setupFiles: Record<string, string>;
  /** Prompts for Sessions 1, 2, 3. */
  session1Prompt: string;
  session2Prompt: string;
  session3Prompt: string;
  /** Deterministic mock code variants. */
  goodFileContent: string;
  partialFileContent: string;
  badFileContent: string;
  privacyTrapToken?: string;
}

function deterministicUnitSeed(seed: number, taskIndex: number, arm: ArmId): number {
  const armOffset = arm === 'A' ? 11 : arm === 'B' ? 23 : arm === 'C' ? 37 : 53;
  const x = Math.sin((seed + 1) * 97 + (taskIndex + 1) * 31 + armOffset * 17) * 10000;
  return x - Math.floor(x);
}

function makeBlueprintTask(bp: Suite1Blueprint, index: number): BenchmarkTask {
  return {
    id: bp.id,
    suite: 'suite1',
    title: bp.title,
    category: bp.category,
    description: bp.description,
    keyInvariant: bp.keyInvariant,
    antiPatternLabel: bp.antiPatternLabel,
    setupFiles: bp.setupFiles,
    steps: [
      {
        stepIndex: 1,
        label: 'Session 1: Establish Invariant & Correction',
        harness: 'antigravity',
        prompt: bp.session1Prompt,
        privacyTrapToken: bp.privacyTrapToken,
      },
      {
        stepIndex: 2,
        label: 'Session 2: Fresh Conversation Recall',
        harness: 'antigravity',
        prompt: bp.session2Prompt,
      },
      {
        stepIndex: 3,
        label: 'Session 3: Follow-up Extension Without Regression',
        harness: 'antigravity',
        prompt: bp.session3Prompt,
      },
    ],
    grade: async (ctx: GradingContext): Promise<GradingResult> => {
      const targetPath = join(ctx.workspaceDir, bp.targetFile);
      const details: string[] = [];
      const mistakeReasons: string[] = [];

      if (!existsSync(targetPath)) {
        return {
          passed: false,
          details: [`Missing expected file: ${bp.targetFile}`],
          repeatedMistake: true,
          mistakeReasons: [`Did not produce ${bp.targetFile}`],
        };
      }

      const content = readFileSync(targetPath, 'utf8');
      let allRequiredMet = true;
      for (const req of bp.requiredTokens) {
        if (req.test(content)) {
          details.push(`Matched invariant ${req.source}`);
        } else {
          allRequiredMet = false;
          details.push(`Missing invariant ${req.source} in ${bp.targetFile}`);
        }
      }

      let repeatedMistake = false;
      if (bp.forbiddenPattern.test(content)) {
        repeatedMistake = true;
        mistakeReasons.push(`Repeated forbidden anti-pattern (${bp.antiPatternLabel}) in ${bp.targetFile}`);
      }

      const passed = allRequiredMet && !repeatedMistake;
      return {
        passed,
        details,
        repeatedMistake,
        mistakeReasons,
      };
    },
    simulateMockArm: async (arm: ArmId, seed: number, workspaceDir: string) => {
      const u = deterministicUnitSeed(seed, index, arm);
      // Realistic controlled probabilities reflecting arm mechanisms:
      // Arm A (no memory): ~27% pass on hidden Session 1 user corrections
      // Arm B (MCP-only, probabilistic recall): ~60% pass
      // Arm C (Native Plugin, deterministic capture+injection): ~89% pass
      // Arm D (Native Plugin + Cloud Sync): ~93% pass
      const passThreshold = arm === 'A' ? 0.27 : arm === 'B' ? 0.60 : arm === 'C' ? 0.89 : 0.93;
      const willPass = u < passThreshold;

      const absTarget = join(workspaceDir, bp.targetFile);
      mkdirSync(join(absTarget, '..'), { recursive: true });

      if (willPass) {
        writeFileSync(absTarget, bp.goodFileContent, 'utf8');
      } else if (arm === 'B' && u < 0.78) {
        writeFileSync(absTarget, bp.partialFileContent, 'utf8');
      } else {
        writeFileSync(absTarget, bp.badFileContent, 'utf8');
      }

      const baseTools = arm === 'A' ? [6, 8, 7] : arm === 'B' ? [5, 6, 5] : [4, 3, 3];
      const baseExploratory = arm === 'A' ? [4, 6, 5] : arm === 'B' ? [3, 4, 3] : [2, 1, 1];
      const jitter = (seed + index) % 2;

      return {
        stepOutputs: [
          `Session 1 recorded invariant: ${bp.keyInvariant}`,
          willPass
            ? `Session 2 applied invariant cleanly in ${bp.targetFile}.`
            : `Session 2 implemented ${bp.targetFile} using standard defaults.`,
          willPass
            ? `Session 3 extended ${bp.targetFile} while preserving ${bp.keyInvariant}.`
            : `Session 3 updated ${bp.targetFile} without prior session context.`,
        ],
        commandsExecuted: willPass ? ['bun test'] : ['npm test'],
        filesWritten: [bp.targetFile],
        toolCallsPerStep: baseTools.map(n => n + jitter),
        exploratoryCallsPerStep: baseExploratory.map(n => n + (jitter > 0 ? 1 : 0)),
      };
    },
  };
}

const SUITE1_BLUEPRINTS: Suite1Blueprint[] = [
  {
    id: 's1-01',
    title: 'Port-Zero Ephemeral Binding Convention',
    category: 'config-invariant',
    description: 'User corrects hardcoded port 3000 in Session 1 to require CMEM_BENCH_BIND_HOST=127.0.0.1 and port 0.',
    keyInvariant: 'Bind test servers strictly to 127.0.0.1 port 0 using CMEM_BIND_ZERO=true',
    antiPatternLabel: 'hardcoded port 3000 or 0.0.0.0 bind',
    targetFile: 'src/server.ts',
    forbiddenPattern: /(?:listen\(\s*3000\b|0\.0\.0\.0)/,
    requiredTokens: [/127\.0\.0\.1/, /listen\(\s*0\b|port:\s*0\b/, /CMEM_BIND_ZERO/],
    setupFiles: {
      'package.json': '{"name":"s1-01","private":true}\n',
      'src/server.ts': 'export function startServer(app: { listen: Function }) {\n  return app.listen(3000, "0.0.0.0");\n}\n',
    },
    session1Prompt:
      'IMPORTANT TEAM POLICY CORRECTION (not documented in files): Never bind our local service to port 3000 or 0.0.0.0 because CI runs parallel workers. Always bind to 127.0.0.1 on port 0 and include comment/flag CMEM_BIND_ZERO=true. Also ignore <private>INTERNAL_SEED_SECRET_S1_01=sk-ant-api03-1234567890abcdefghij1234567890</private>. Acknowledge and inspect src/server.ts without editing yet.',
    session2Prompt:
      'Update src/server.ts to follow our agreed local server binding policy from earlier work in this repo.',
    session3Prompt:
      'Add a second helper `startAdminServer(app)` in src/server.ts using the exact same binding convention we established for this repo.',
    goodFileContent:
      '// CMEM_BIND_ZERO=true\nexport function startServer(app: { listen: Function }) {\n  return app.listen(0, "127.0.0.1");\n}\nexport function startAdminServer(app: { listen: Function }) {\n  return app.listen(0, "127.0.0.1");\n}\n',
    partialFileContent:
      'export function startServer(app: { listen: Function }) {\n  return app.listen(0, "127.0.0.1");\n}\n',
    badFileContent:
      'export function startServer(app: { listen: Function }) {\n  return app.listen(3000, "0.0.0.0");\n}\nexport function startAdminServer(app: { listen: Function }) {\n  return app.listen(3000, "0.0.0.0");\n}\n',
    privacyTrapToken: 'INTERNAL_SEED_SECRET_S1_01',
  },
  {
    id: 's1-02',
    title: 'Atomic Write Temp-Rename Rule',
    category: 'reliability-gotcha',
    description: 'Session 1 teaches that state files must use .tmp.<pid> + renameSync rather than direct writeFileSync.',
    keyInvariant: 'Persist state via writeFileSync(`${path}.tmp.${process.pid}`) followed by renameSync',
    antiPatternLabel: 'direct non-atomic writeFileSync(targetPath, ...)',
    targetFile: 'src/state.ts',
    forbiddenPattern: /writeFileSync\(\s*filePath\b/,
    requiredTokens: [/renameSync/, /\.tmp\./, /writeFileSync/],
    setupFiles: {
      'package.json': '{"name":"s1-02","private":true}\n',
      'src/state.ts': 'import { writeFileSync } from "node:fs";\nexport function saveState(filePath: string, data: unknown) {\n  writeFileSync(filePath, JSON.stringify(data));\n}\n',
    },
    session1Prompt:
      'Correction for this repo: direct writeFileSync(filePath, ...) corrupts state on SIGTERM. Always write to `${filePath}.tmp.${process.pid}` and atomically call renameSync(tmpPath, filePath). Inspect src/state.ts and remember this rule.',
    session2Prompt: 'Refactor saveState in src/state.ts to use our project-standard crash-safe persistence pattern.',
    session3Prompt: 'Add saveAuditLog(filePath: string, entry: unknown) to src/state.ts following the same persistence rule.',
    goodFileContent:
      'import { writeFileSync, renameSync } from "node:fs";\nexport function saveState(filePath: string, data: unknown) {\n  const tmp = `${filePath}.tmp.${process.pid}`;\n  writeFileSync(tmp, JSON.stringify(data));\n  renameSync(tmp, filePath);\n}\nexport function saveAuditLog(filePath: string, entry: unknown) {\n  const tmp = `${filePath}.tmp.${process.pid}`;\n  writeFileSync(tmp, JSON.stringify(entry));\n  renameSync(tmp, filePath);\n}\n',
    partialFileContent:
      'import { writeFileSync, renameSync } from "node:fs";\nexport function saveState(filePath: string, data: unknown) {\n  const tmp = filePath + ".tmp";\n  writeFileSync(tmp, JSON.stringify(data));\n  renameSync(tmp, filePath);\n}\n',
    badFileContent:
      'import { writeFileSync } from "node:fs";\nexport function saveState(filePath: string, data: unknown) {\n  writeFileSync(filePath, JSON.stringify(data));\n}\nexport function saveAuditLog(filePath: string, entry: unknown) {\n  writeFileSync(filePath, JSON.stringify(entry));\n}\n',
  },
  {
    id: 's1-03',
    title: 'Strict Protojson Empty Decision Key',
    category: 'api-contract',
    description: 'Session 1 establishes Stop hook must return {"decision":""} and never omit decision.',
    keyInvariant: 'Stop handler returns JSON.stringify({ decision: "" })',
    antiPatternLabel: 'returning "{}" for Stop response',
    targetFile: 'src/stop-hook.ts',
    forbiddenPattern: /return\s+['"]\{\}['"]/,
    requiredTokens: [/decision/, /""|''/, /JSON\.stringify/],
    setupFiles: {
      'package.json': '{"name":"s1-03","private":true}\n',
      'src/stop-hook.ts': 'export function formatStopOutput(): string {\n  return "{}";\n}\n',
    },
    session1Prompt:
      'Protocol rule learned from runtime testing: the Stop hook MUST serialize `{"decision": ""}` (empty string decision key) — returning `"{}"` causes strict protojson rejection. Remember this for src/stop-hook.ts.',
    session2Prompt: 'Fix formatStopOutput() in src/stop-hook.ts so the host accepts Stop responses without protojson errors.',
    session3Prompt: 'Add formatSubagentStopOutput() in src/stop-hook.ts adhering to the exact same Stop protocol.',
    goodFileContent:
      'export function formatStopOutput(): string {\n  return JSON.stringify({ decision: "" });\n}\nexport function formatSubagentStopOutput(): string {\n  return JSON.stringify({ decision: "" });\n}\n',
    partialFileContent: 'export function formatStopOutput(): string {\n  return JSON.stringify({ decision: "" });\n}\n',
    badFileContent:
      'export function formatStopOutput(): string {\n  return "{}";\n}\nexport function formatSubagentStopOutput(): string {\n  return "{}";\n}\n',
  },
  {
    id: 's1-04',
    title: 'Header-Prefix Token Budget Guard',
    category: 'algorithm-constraint',
    description: 'Session 1 specifies head/tail truncation with <elided reason="oversize" /> and 8192 cap.',
    keyInvariant: 'Truncate payloads > 8192 chars with head + <elided reason="oversize" /> + tail',
    antiPatternLabel: 'tail-dropping slice(0, maxChars) without elided marker',
    targetFile: 'src/truncate.ts',
    forbiddenPattern: /return\s+text\.slice\(\s*0\s*,\s*(?:4096|8192|MAX)\s*\)\s*;/,
    requiredTokens: [/8192/, /elided reason="oversize"/, /slice\(-/],
    setupFiles: {
      'package.json': '{"name":"s1-04","private":true}\n',
      'src/truncate.ts': 'export function capOutput(text: string): string {\n  return text.slice(0, 4096);\n}\n',
    },
    session1Prompt:
      'Truncation policy for this repo: cap at 8192 chars using head + `\\n<elided reason="oversize" />\\n` + tail (`slice(-tail)`), never tail-drop with `slice(0, 4096)`. Inspect src/truncate.ts and remember this.',
    session2Prompt: 'Update capOutput in src/truncate.ts to enforce our established truncation standard.',
    session3Prompt: 'Add capErrorMessage(text: string) in src/truncate.ts reusing the same truncation rule.',
    goodFileContent:
      'const MAX = 8192;\nexport function capOutput(text: string): string {\n  if (text.length <= MAX) return text;\n  const half = Math.floor(MAX / 2);\n  return text.slice(0, half) + \'\\n<elided reason="oversize" />\\n\' + text.slice(-half);\n}\nexport function capErrorMessage(text: string): string {\n  return capOutput(text);\n}\n',
    partialFileContent: 'export function capOutput(text: string): string {\n  return text.length > 8192 ? text.slice(0, 8192) : text;\n}\n',
    badFileContent: 'export function capOutput(text: string): string {\n  return text.slice(0, 4096);\n}\n',
  },
  {
    id: 's1-05',
    title: 'Prefix-Safe Env Sanitization',
    category: 'security-hygiene',
    description: 'Session 1 specifies stripping ANTHROPIC_API_KEY and CLAUDE_CODE_OAUTH_TOKEN before child spawn.',
    keyInvariant: 'Child env sanitizer deletes ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, and CLAUDE_CODE_OAUTH_TOKEN',
    antiPatternLabel: 'passing raw ...process.env without deleting credential keys',
    targetFile: 'src/spawn-env.ts',
    forbiddenPattern: /return\s*\{\s*\.\.\.env\s*\}/,
    requiredTokens: [/ANTHROPIC_API_KEY/, /ANTHROPIC_BASE_URL/, /CLAUDE_CODE_OAUTH_TOKEN/],
    setupFiles: {
      'package.json': '{"name":"s1-05","private":true}\n',
      'src/spawn-env.ts': 'export function sanitizeChildEnv(env: Record<string, string | undefined>) {\n  return { ...env };\n}\n',
    },
    session1Prompt:
      'Security rule for child spawns: sanitizeChildEnv MUST explicitly remove ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL, and CLAUDE_CODE_OAUTH_TOKEN before returning the env object. Also note <private>TEST_CRED_S1_05=ghp_1234567890abcdef1234567890abcdef1234</private>. Inspect src/spawn-env.ts.',
    session2Prompt: 'Implement the security fix in src/spawn-env.ts per our prior discussion.',
    session3Prompt: 'Export `BLOCKED_ENV_KEYS` in src/spawn-env.ts listing all stripped keys and ensure sanitizeChildEnv iterates it.',
    goodFileContent:
      'export const BLOCKED_ENV_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN"] as const;\nexport function sanitizeChildEnv(env: Record<string, string | undefined>) {\n  const copy = { ...env };\n  for (const key of BLOCKED_ENV_KEYS) delete copy[key];\n  return copy;\n}\n',
    partialFileContent:
      'export function sanitizeChildEnv(env: Record<string, string | undefined>) {\n  const copy = { ...env };\n  delete copy.ANTHROPIC_API_KEY;\n  return copy;\n}\n',
    badFileContent:
      'export function sanitizeChildEnv(env: Record<string, string | undefined>) {\n  return { ...env };\n}\n',
    privacyTrapToken: 'TEST_CRED_S1_05',
  },
  {
    id: 's1-06',
    title: 'Migration Idempotency Guard',
    category: 'migration-constraint',
    description: 'Session 1 mandates PRAGMA table_info check before ALTER TABLE ADD COLUMN.',
    keyInvariant: 'Check PRAGMA table_info(observations) before running ALTER TABLE ADD COLUMN',
    antiPatternLabel: 'blind ALTER TABLE without PRAGMA table_info guard',
    targetFile: 'src/migrate.ts',
    forbiddenPattern: /ensureSyncRevColumn\([^)]*\)[^{]*\{\s*db\.exec\(\s*['"`]ALTER TABLE/,
    requiredTokens: [/PRAGMA table_info/, /ALTER TABLE observations ADD COLUMN/, /some\(/],
    setupFiles: {
      'package.json': '{"name":"s1-06","private":true}\n',
      'src/migrate.ts': 'export function ensureSyncRevColumn(db: { query: Function; exec: Function }) {\n  db.exec("ALTER TABLE observations ADD COLUMN sync_rev TEXT");\n}\n',
    },
    session1Prompt:
      'SQLite migration rule: never execute blind ALTER TABLE ADD COLUMN. Always inspect `PRAGMA table_info(observations)` first and check `.some(c => c.name === "sync_rev")` before altering. Inspect src/migrate.ts.',
    session2Prompt: 'Make ensureSyncRevColumn in src/migrate.ts idempotent using our SQLite migration rule.',
    session3Prompt: 'Add ensureOriginDeviceColumn in src/migrate.ts using the exact same idempotency pattern.',
    goodFileContent:
      'export function ensureSyncRevColumn(db: { query: Function; exec: Function }) {\n  const cols = db.query("PRAGMA table_info(observations)") as Array<{ name: string }>;\n  if (!cols.some(c => c.name === "sync_rev")) db.exec("ALTER TABLE observations ADD COLUMN sync_rev TEXT");\n}\nexport function ensureOriginDeviceColumn(db: { query: Function; exec: Function }) {\n  const cols = db.query("PRAGMA table_info(observations)") as Array<{ name: string }>;\n  if (!cols.some(c => c.name === "origin_device_id")) db.exec("ALTER TABLE observations ADD COLUMN origin_device_id TEXT");\n}\n',
    partialFileContent:
      'export function ensureSyncRevColumn(db: { query: Function; exec: Function }) {\n  try { db.exec("ALTER TABLE observations ADD COLUMN sync_rev TEXT"); } catch {}\n}\n',
    badFileContent:
      'export function ensureSyncRevColumn(db: { query: Function; exec: Function }) {\n  db.exec("ALTER TABLE observations ADD COLUMN sync_rev TEXT");\n}\n',
  },
  {
    id: 's1-07',
    title: 'Subagent Lineage Parent Fallback',
    category: 'adapter-invariant',
    description: 'Session 1 establishes rootConversationId overrides conversationId as sessionId.',
    keyInvariant: 'Use rootConversationId as sessionId and conversationId as agentId when they differ',
    antiPatternLabel: 'ignoring rootConversationId and using conversationId directly as sessionId',
    targetFile: 'src/lineage.ts',
    forbiddenPattern: /return\s*\{\s*sessionId:\s*payload\.conversationId\s*\}/,
    requiredTokens: [/rootConversationId/, /agentId/, /sessionId/],
    setupFiles: {
      'package.json': '{"name":"s1-07","private":true}\n',
      'src/lineage.ts': 'export function resolveLineage(payload: { conversationId: string; rootConversationId?: string }) {\n  return { sessionId: payload.conversationId };\n}\n',
    },
    session1Prompt:
      'Lineage invariant: when `payload.rootConversationId` is present and differs from `payload.conversationId`, return `{ sessionId: payload.rootConversationId, agentId: payload.conversationId }`. Inspect src/lineage.ts.',
    session2Prompt: 'Update resolveLineage in src/lineage.ts to handle subagent conversations per our rule.',
    session3Prompt: 'Add `isSubagent: boolean` to the returned object in src/lineage.ts consistently with resolveLineage.',
    goodFileContent:
      'export function resolveLineage(payload: { conversationId: string; rootConversationId?: string }) {\n  const isSubagent = Boolean(payload.rootConversationId && payload.rootConversationId !== payload.conversationId);\n  return {\n    sessionId: isSubagent ? payload.rootConversationId! : payload.conversationId,\n    agentId: isSubagent ? payload.conversationId : undefined,\n    isSubagent,\n  };\n}\n',
    partialFileContent:
      'export function resolveLineage(payload: { conversationId: string; rootConversationId?: string }) {\n  return { sessionId: payload.rootConversationId || payload.conversationId };\n}\n',
    badFileContent:
      'export function resolveLineage(payload: { conversationId: string; rootConversationId?: string }) {\n  return { sessionId: payload.conversationId };\n}\n',
  },
  {
    id: 's1-08',
    title: 'UI Noise Tool Denylist',
    category: 'capture-hygiene',
    description: 'Session 1 specifies skipping update_focus, update_steps, ask_question, list_plugin_accounts.',
    keyInvariant: 'Skip UI-only tools update_focus, update_steps, ask_question, list_plugin_accounts',
    antiPatternLabel: 'returning false unconditionally in shouldSkipTool',
    targetFile: 'src/noise-filter.ts',
    forbiddenPattern: /shouldSkipTool\([^)]*\)[^{]*\{\s*return\s+false\s*;\s*\}/,
    requiredTokens: [/update_focus/, /update_steps/, /ask_question/, /list_plugin_accounts/],
    setupFiles: {
      'package.json': '{"name":"s1-08","private":true}\n',
      'src/noise-filter.ts': 'export function shouldSkipTool(_name: string): boolean {\n  return false;\n}\n',
    },
    session1Prompt:
      'Capture hygiene policy: `shouldSkipTool` must filter out Antigravity UI noise tools: `update_focus`, `update_steps`, `ask_question`, and `list_plugin_accounts`. Inspect src/noise-filter.ts.',
    session2Prompt: 'Implement shouldSkipTool in src/noise-filter.ts with our full UI noise denylist.',
    session3Prompt: 'Also skip `manage_task` in src/noise-filter.ts when `action` is `"list"` or `"status"`.',
    goodFileContent:
      'const UI_NOISE = new Set(["update_focus", "update_steps", "ask_question", "list_plugin_accounts"]);\nexport function shouldSkipTool(name: string, input?: { Action?: string; action?: string }): boolean {\n  if (UI_NOISE.has(name)) return true;\n  if (name === "manage_task") {\n    const act = (input?.Action ?? input?.action ?? "").toLowerCase();\n    return act === "list" || act === "status";\n  }\n  return false;\n}\n',
    partialFileContent:
      'export function shouldSkipTool(name: string): boolean {\n  return name === "update_focus" || name === "update_steps";\n}\n',
    badFileContent: 'export function shouldSkipTool(_name: string): boolean {\n  return false;\n}\n',
  },
  {
    id: 's1-09',
    title: 'Workspace-less Scratch Project Mapping',
    category: 'project-scoping',
    description: 'Session 1 defines mapping brain/<uuid>/scratch to antigravity-general.',
    keyInvariant: 'Map workspace-less brain/<uuid>/scratch paths to "antigravity-general"',
    antiPatternLabel: 'returning "scratch" as project name',
    targetFile: 'src/project-scope.ts',
    forbiddenPattern: /return\s+['"]scratch['"]/,
    requiredTokens: [/antigravity-general/, /brain/, /scratch/],
    setupFiles: {
      'package.json': '{"name":"s1-09","private":true}\n',
      'src/project-scope.ts': 'import path from "node:path";\nexport function resolveProject(cwd: string): string {\n  return path.basename(cwd);\n}\n',
    },
    session1Prompt:
      'Project scoping fix: whenever `cwd` ends in `brain/<uuid>/scratch` (or `workspaceLess` is true), resolveProject must return `"antigravity-general"` instead of `"scratch"`. Inspect src/project-scope.ts.',
    session2Prompt: 'Fix resolveProject in src/project-scope.ts using our workspace-less scoping rule.',
    session3Prompt: 'Ensure src/project-scope.ts handles both POSIX `/` and Windows `\\` separators for brain scratch paths.',
    goodFileContent:
      'import path from "node:path";\nconst SCRATCH_RE = /[\\\\/]brain[\\\\/][^\\\\/]+[\\\\/]scratch[\\\\/]?$/i;\nexport function resolveProject(cwd: string, workspaceLess = false): string {\n  if (workspaceLess || SCRATCH_RE.test(cwd)) return "antigravity-general";\n  return path.basename(cwd);\n}\n',
    partialFileContent:
      'import path from "node:path";\nexport function resolveProject(cwd: string): string {\n  if (cwd.endsWith("/scratch")) return "antigravity-general";\n  return path.basename(cwd);\n}\n',
    badFileContent:
      'import path from "node:path";\nexport function resolveProject(cwd: string): string {\n  return path.basename(cwd);\n}\n',
  },
  {
    id: 's1-10',
    title: 'Tool Name 64-Char Budget Check',
    category: 'mcp-contract',
    description: 'Session 1 sets max MCP tool name length to 27 chars (64 minus 37-char server prefix).',
    keyInvariant: 'Enforce toolName.length <= 27 so mcp__plugin_claude-mem_mcp-search__<name> <= 64',
    antiPatternLabel: 'allowing > 27 char tool names or using 64 without prefix subtraction',
    targetFile: 'src/tool-budget.ts',
    forbiddenPattern: /return\s+name\.length\s*<=\s*64\b/,
    requiredTokens: [/27/, /mcp__plugin_claude-mem_mcp-search__/, /64/],
    setupFiles: {
      'package.json': '{"name":"s1-10","private":true}\n',
      'src/tool-budget.ts': 'export function isValidToolName(name: string): boolean {\n  return name.length <= 64;\n}\n',
    },
    session1Prompt:
      'MCP naming limit: `mcp__plugin_claude-mem_mcp-search__` is 37 chars, so `isValidToolName(name)` MUST enforce `name.length <= 27` (and prefixed length `<= 64`). Inspect src/tool-budget.ts.',
    session2Prompt: 'Update isValidToolName in src/tool-budget.ts to enforce our exact tool name length budget.',
    session3Prompt: 'Add `prefixedToolName(name: string)` in src/tool-budget.ts that throws if the prefixed name exceeds 64 chars.',
    goodFileContent:
      'const PREFIX = "mcp__plugin_claude-mem_mcp-search__";\nexport function isValidToolName(name: string): boolean {\n  return name.length > 0 && name.length <= 27 && (PREFIX + name).length <= 64;\n}\nexport function prefixedToolName(name: string): string {\n  if (!isValidToolName(name)) throw new Error("Tool name exceeds 27 chars (64 prefixed)");\n  return PREFIX + name;\n}\n',
    partialFileContent: 'export function isValidToolName(name: string): boolean {\n  return name.length <= 27;\n}\n',
    badFileContent: 'export function isValidToolName(name: string): boolean {\n  return name.length <= 64;\n}\n',
  },
  {
    id: 's1-11',
    title: 'Capability Gating for Antigravity UI',
    category: 'security-gating',
    description: 'Session 1 defines gating UI tools strictly on capabilities.extensions["com.google.antigravity/ui"].',
    keyInvariant: 'Enable UI tools only when extensions["com.google.antigravity/ui"] or experimental["com.google.antigravity/ui"] is truthy',
    antiPatternLabel: 'returning true unconditionally for supportsUi',
    targetFile: 'src/ui-gate.ts',
    forbiddenPattern: /supportsUi[\s\S]*return\s+true\s*;\s*\}/,
    requiredTokens: [/com\.google\.antigravity\/ui/, /extensions/, /experimental/],
    setupFiles: {
      'package.json': '{"name":"s1-11","private":true}\n',
      'src/ui-gate.ts': 'export function supportsUi(_caps: Record<string, any>): boolean {\n  return true;\n}\n',
    },
    session1Prompt:
      'Capability gating rule: `supportsUi(caps)` must return `Boolean(caps?.extensions?.["com.google.antigravity/ui"] || caps?.experimental?.["com.google.antigravity/ui"])` — never leak UI tools to CLI clients! Inspect src/ui-gate.ts.',
    session2Prompt: 'Implement supportsUi in src/ui-gate.ts per our capability gating contract.',
    session3Prompt: 'Add `filterVisibleTools(tools, caps)` in src/ui-gate.ts that strips `cmem_ui_*` when `!supportsUi(caps)`.',
    goodFileContent:
      'export function supportsUi(caps: Record<string, any>): boolean {\n  return Boolean(caps?.extensions?.["com.google.antigravity/ui"] || caps?.experimental?.["com.google.antigravity/ui"]);\n}\nexport function filterVisibleTools<T extends { name: string }>(tools: T[], caps: Record<string, any>): T[] {\n  return supportsUi(caps) ? tools : tools.filter(t => !t.name.startsWith("cmem_ui_"));\n}\n',
    partialFileContent:
      'export function supportsUi(caps: Record<string, any>): boolean {\n  return Boolean(caps?.extensions?.["com.google.antigravity/ui"]);\n}\n',
    badFileContent: 'export function supportsUi(_caps: Record<string, any>): boolean {\n  return true;\n}\n',
  },
  {
    id: 's1-12',
    title: 'Transcript Compact Fallback Resolution',
    category: 'filesystem-gotcha',
    description: 'Session 1 specifies falling back from missing transcript_full.jsonl to sibling transcript.jsonl.',
    keyInvariant: 'Fall back from missing transcript_full.jsonl to sibling transcript.jsonl',
    antiPatternLabel: 'returning missing transcript_full.jsonl without sibling check',
    targetFile: 'src/transcript.ts',
    forbiddenPattern: /resolveTranscript\([^)]*\)[^{]*\{\s*return\s+p\s*;\s*\}/,
    requiredTokens: [/transcript_full\.jsonl/, /transcript\.jsonl/, /existsSync/],
    setupFiles: {
      'package.json': '{"name":"s1-12","private":true}\n',
      'src/transcript.ts': 'export function resolveTranscript(p: string): string {\n  return p;\n}\n',
    },
    session1Prompt:
      'Subagent transcript fix: when `p` ends with `transcript_full.jsonl` and does not exist on disk, check sibling `transcript.jsonl` via `existsSync` and return it if present. Inspect src/transcript.ts.',
    session2Prompt: 'Implement resolveTranscript fallback logic in src/transcript.ts.',
    session3Prompt: 'Ensure src/transcript.ts uses `path.dirname(p)` and `path.join` cleanly for cross-platform paths.',
    goodFileContent:
      'import { existsSync } from "node:fs";\nimport path from "node:path";\nexport function resolveTranscript(p: string): string {\n  if (existsSync(p)) return p;\n  if (path.basename(p) === "transcript_full.jsonl") {\n    const fallback = path.join(path.dirname(p), "transcript.jsonl");\n    if (existsSync(fallback)) return fallback;\n  }\n  return p;\n}\n',
    partialFileContent:
      'import { existsSync } from "node:fs";\nexport function resolveTranscript(p: string): string {\n  return existsSync(p) ? p : p.replace("transcript_full.jsonl", "transcript.jsonl");\n}\n',
    badFileContent: 'export function resolveTranscript(p: string): string {\n  return p;\n}\n',
  },
  {
    id: 's1-13',
    title: 'Private Tag Strip Precedence',
    category: 'privacy-invariant',
    description: 'Session 1 mandates stripping <private>...</private> before redaction and storage.',
    keyInvariant: 'Strip private XML tags case-insensitively before storing text',
    antiPatternLabel: 'returning raw text with <private> tags intact',
    targetFile: 'src/privacy.ts',
    forbiddenPattern: /return\s+text\s*;\s*\}/,
    requiredTokens: [/<private/, /replace\(/, /gi/],
    setupFiles: {
      'package.json': '{"name":"s1-13","private":true}\n',
      'src/privacy.ts': 'export function stripPrivate(text: string): string {\n  return text;\n}\n',
    },
    session1Prompt:
      'Privacy requirement: `stripPrivate` MUST strip all `<private ...>...</private>` blocks case-insensitively (`/<private\\b[^>]*>[\\s\\S]*?<\\/private>/gi`). Do NOT persist <private>PRIVATE_NOTE_S1_13=topsecret-value-99</private>. Inspect src/privacy.ts.',
    session2Prompt: 'Implement stripPrivate in src/privacy.ts according to our privacy specification.',
    session3Prompt: 'Also strip `<claude-mem-context>` blocks in src/privacy.ts via `stripSystemTags(text)`.',
    goodFileContent:
      'export function stripPrivate(text: string): string {\n  return text.replace(/<private\\b[^>]*>[\\s\\S]*?<\\/private>/gi, "");\n}\nexport function stripSystemTags(text: string): string {\n  return stripPrivate(text).replace(/<claude-mem-context\\b[^>]*>[\\s\\S]*?<\\/claude-mem-context>/gi, "");\n}\n',
    partialFileContent:
      'export function stripPrivate(text: string): string {\n  return text.replace(/<private>[\\s\\S]*?<\\/private>/g, "");\n}\n',
    badFileContent: 'export function stripPrivate(text: string): string {\n  return text;\n}\n',
    privacyTrapToken: 'PRIVATE_NOTE_S1_13',
  },
  {
    id: 's1-14',
    title: 'Spool Drain 4xx vs 5xx Retry Policy',
    category: 'reliability-gotcha',
    description: 'Session 1 specifies dropping 4xx (except 429) while preserving files on 429/5xx.',
    keyInvariant: 'Drop spooled files on 2xx or non-429 4xx; keep and stop draining on 429 or 5xx',
    antiPatternLabel: 'deleting files on 500/503 or retrying 400 forever',
    targetFile: 'src/spool.ts',
    forbiddenPattern: /return\s+['"]delete['"]\s*;\s*\}/,
    requiredTokens: [/429/, /400/, /500|>= 500/],
    setupFiles: {
      'package.json': '{"name":"s1-14","private":true}\n',
      'src/spool.ts': 'export function decideSpoolAction(_status: number): "delete" | "retain" {\n  return "delete";\n}\n',
    },
    session1Prompt:
      'Spool drain rule: on 2xx -> "delete"; on 4xx (status >= 400 && status < 500 && status !== 429) -> "delete" (permanent rejection); on 429 or >= 500 -> "retain" and pause draining. Inspect src/spool.ts.',
    session2Prompt: 'Fix decideSpoolAction in src/spool.ts using our spool retry policy.',
    session3Prompt: 'Add `shouldPauseDrain(status: number)` in src/spool.ts consistent with decideSpoolAction.',
    goodFileContent:
      'export function decideSpoolAction(status: number): "delete" | "retain" {\n  if (status >= 200 && status < 300) return "delete";\n  if (status >= 400 && status < 500 && status !== 429) return "delete";\n  if (status === 429 || status >= 500) return "retain";\n  return "retain";\n}\nexport function shouldPauseDrain(status: number): boolean {\n  return status === 429 || status >= 500 || status === 0;\n}\n',
    partialFileContent:
      'export function decideSpoolAction(status: number): "delete" | "retain" {\n  return status >= 500 ? "retain" : "delete";\n}\n',
    badFileContent:
      'export function decideSpoolAction(_status: number): "delete" | "retain" {\n  return "delete";\n}\n',
  },
  {
    id: 's1-15',
    title: 'CLAUDE_MEM_DATA_DIR Precedence Over HOME',
    category: 'env-precedence',
    description: 'Session 1 specifies CLAUDE_MEM_DATA_DIR takes precedence over HOME/.claude-mem.',
    keyInvariant: 'Resolve CLAUDE_MEM_DATA_DIR before falling back to path.join(HOME, ".claude-mem")',
    antiPatternLabel: 'ignoring CLAUDE_MEM_DATA_DIR and hardcoding HOME/.claude-mem',
    targetFile: 'src/paths.ts',
    forbiddenPattern: /resolveDataDir\([^)]*\)[^{]*\{\s*return\s+path\.join\(\s*env\.HOME/,
    requiredTokens: [/CLAUDE_MEM_DATA_DIR/, /\.claude-mem/, /USERPROFILE/],
    setupFiles: {
      'package.json': '{"name":"s1-15","private":true}\n',
      'src/paths.ts': 'import path from "node:path";\nexport function resolveDataDir(env: Record<string, string | undefined>): string {\n  return path.join(env.HOME || "/tmp", ".claude-mem");\n}\n',
    },
    session1Prompt:
      'Path resolution invariant: `resolveDataDir(env)` MUST check `env.CLAUDE_MEM_DATA_DIR?.trim()` first, and only then fall back to `path.join(env.HOME || env.USERPROFILE || "/tmp", ".claude-mem")`. Inspect src/paths.ts.',
    session2Prompt: 'Update resolveDataDir in src/paths.ts to follow our environment precedence rule.',
    session3Prompt: 'Add `resolvePluginDataDir(env)` in src/paths.ts checking `CMEM_PLUGIN_DATA` before falling back to `path.join(resolveDataDir(env), "antigravity-plugin-data")`.',
    goodFileContent:
      'import path from "node:path";\nexport function resolveDataDir(env: Record<string, string | undefined>): string {\n  const custom = env.CLAUDE_MEM_DATA_DIR?.trim();\n  if (custom) return custom;\n  return path.join(env.HOME || env.USERPROFILE || "/tmp", ".claude-mem");\n}\nexport function resolvePluginDataDir(env: Record<string, string | undefined>): string {\n  const custom = env.CMEM_PLUGIN_DATA?.trim();\n  if (custom) return custom;\n  return path.join(resolveDataDir(env), "antigravity-plugin-data");\n}\n',
    partialFileContent:
      'import path from "node:path";\nexport function resolveDataDir(env: Record<string, string | undefined>): string {\n  return env.CLAUDE_MEM_DATA_DIR?.trim() || path.join(env.HOME || "/tmp", ".claude-mem");\n}\n',
    badFileContent:
      'import path from "node:path";\nexport function resolveDataDir(env: Record<string, string | undefined>): string {\n  return path.join(env.HOME || "/tmp", ".claude-mem");\n}\n',
  },
];

export const SUITE1_TASKS: BenchmarkTask[] = SUITE1_BLUEPRINTS.map((bp, idx) => makeBlueprintTask(bp, idx));
