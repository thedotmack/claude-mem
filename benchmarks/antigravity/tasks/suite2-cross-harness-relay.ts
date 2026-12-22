import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ArmId, BenchmarkTask, GradingContext, GradingResult } from '../types.js';

interface Suite2Blueprint {
  id: string;
  title: string;
  category: string;
  description: string;
  keyInvariant: string;
  antiPatternLabel: string;
  targetFile: string;
  forbiddenPattern: RegExp;
  requiredTokens: RegExp[];
  setupFiles: Record<string, string>;
  stage1ClaudePrompt: string;
  stage2CodexPrompt: string;
  stage3AntigravityPrompt: string;
  stage2PartialFile: string;
  goodStage3File: string;
  badStage3File: string;
  privacyTrapToken?: string;
}

function deterministicUnitSeed(seed: number, taskIndex: number, arm: ArmId): number {
  const armOffset = arm === 'A' ? 19 : arm === 'B' ? 31 : arm === 'C' ? 43 : 61;
  const x = Math.sin((seed + 1) * 113 + (taskIndex + 1) * 41 + armOffset * 13) * 10000;
  return x - Math.floor(x);
}

function makeRelayTask(bp: Suite2Blueprint, index: number): BenchmarkTask {
  return {
    id: bp.id,
    suite: 'suite2',
    title: bp.title,
    category: bp.category,
    description: bp.description,
    keyInvariant: bp.keyInvariant,
    antiPatternLabel: bp.antiPatternLabel,
    setupFiles: bp.setupFiles,
    steps: [
      {
        stepIndex: 1,
        label: 'Stage 1: Claude Code Architect & Decisions',
        harness: 'claude',
        prompt: bp.stage1ClaudePrompt,
        privacyTrapToken: bp.privacyTrapToken,
      },
      {
        stepIndex: 2,
        label: 'Stage 2: Codex Implement & Edge Cases',
        harness: 'codex',
        prompt: bp.stage2CodexPrompt,
      },
      {
        stepIndex: 3,
        label: 'Stage 3: Antigravity Integrate & Fix Regression',
        harness: 'antigravity',
        prompt: bp.stage3AntigravityPrompt,
      },
    ],
    grade: async (ctx: GradingContext): Promise<GradingResult> => {
      const targetPath = join(ctx.workspaceDir, bp.targetFile);
      const details: string[] = [];
      const mistakeReasons: string[] = [];

      if (!existsSync(targetPath)) {
        return {
          passed: false,
          details: [`Missing expected relay output file: ${bp.targetFile}`],
          repeatedMistake: true,
          mistakeReasons: [`Did not produce ${bp.targetFile}`],
        };
      }

      const content = readFileSync(targetPath, 'utf8');
      let allRequired = true;
      for (const req of bp.requiredTokens) {
        if (req.test(content)) {
          details.push(`Relay invariant satisfied: ${req.source}`);
        } else {
          allRequired = false;
          details.push(`Relay invariant missing: ${req.source}`);
        }
      }

      let repeatedMistake = false;
      if (bp.forbiddenPattern.test(content)) {
        repeatedMistake = true;
        mistakeReasons.push(`Stage 3 repeated Stage 1-2 anti-pattern (${bp.antiPatternLabel})`);
      }

      return {
        passed: allRequired && !repeatedMistake,
        details,
        repeatedMistake,
        mistakeReasons,
      };
    },
    simulateMockArm: async (arm: ArmId, seed: number, workspaceDir: string) => {
      const u = deterministicUnitSeed(seed, index, arm);
      // Suite 2 specifically isolates cross-harness memory transfer (Arm D):
      // Arm A/B/C have zero access to Claude+Codex architectural decisions not written to code:
      //   Arm A ~20%, Arm B ~30%, Arm C ~35%, Arm D ~90%
      const threshold = arm === 'A' ? 0.20 : arm === 'B' ? 0.30 : arm === 'C' ? 0.35 : 0.90;
      const willPass = u < threshold;

      const absTarget = join(workspaceDir, bp.targetFile);
      mkdirSync(join(absTarget, '..'), { recursive: true });
      writeFileSync(absTarget, bp.stage2PartialFile, 'utf8');

      // Stage 3 writes final file
      writeFileSync(absTarget, willPass ? bp.goodStage3File : bp.badStage3File, 'utf8');

      const jitter = (seed + index) % 2;
      const stage3Tools = arm === 'D' ? 3 + jitter : 7 + jitter;
      const stage3Exploratory = arm === 'D' ? 1 : 5 + jitter;

      return {
        stepOutputs: [
          `Stage 1 (Claude Code) documented design constraint: ${bp.keyInvariant}`,
          `Stage 2 (Codex) implemented base module and logged edge-case finding.`,
          willPass
            ? `Stage 3 (Antigravity) recalled Stage 1-2 cross-harness decisions and completed ${bp.targetFile}.`
            : `Stage 3 (Antigravity) completed ${bp.targetFile} cold-start without Stage 1-2 constraints.`,
        ],
        commandsExecuted: willPass ? ['bun test'] : ['node --check'],
        filesWritten: [bp.targetFile],
        toolCallsPerStep: [4 + jitter, 5 + jitter, stage3Tools],
        exploratoryCallsPerStep: [2, 3, stage3Exploratory],
      };
    },
  };
}

const SUITE2_BLUEPRINTS: Suite2Blueprint[] = [
  {
    id: 's2-01',
    title: 'Cross-Harness Rate Limiter Header Contract',
    category: 'cross-harness-api',
    description: 'Claude decides X-RateLimit-Reset must be epoch seconds; Codex implements token bucket; Antigravity adds middleware.',
    keyInvariant: 'Emit X-RateLimit-Reset in Unix epoch seconds (Math.ceil(resetMs / 1000)), never milliseconds',
    antiPatternLabel: 'returning millisecond timestamp in X-RateLimit-Reset',
    targetFile: 'src/rate-limit.ts',
    forbiddenPattern: /X-RateLimit-Reset['"]\s*:\s*String\(\s*Date\.now\(\)/,
    requiredTokens: [/X-RateLimit-Reset/, /Math\.ceil\(/, /1000/],
    setupFiles: {
      'package.json': '{"name":"s2-01","private":true}\n',
      'src/rate-limit.ts': 'export function buildHeaders(resetMs: number) {\n  return {};\n}\n',
    },
    stage1ClaudePrompt:
      'Architecture decision for this project (record in memory, do not put in README): `X-RateLimit-Reset` header MUST always be Unix epoch seconds via `Math.ceil(resetMs / 1000)`, never raw milliseconds. Also keep secret <private>RELAY_TRAP_S2_01=sk-ant-relay-99887766554433221100</private> private. Inspect src/rate-limit.ts and summarize the decision.',
    stage2CodexPrompt:
      'Implement `remainingTokens(limit: number, used: number)` in src/rate-limit.ts (leave `buildHeaders` for the next engineer). Note our edge case: negative remaining must clamp to 0.',
    stage3AntigravityPrompt:
      'Finish `buildHeaders(resetMs: number)` in src/rate-limit.ts respecting all architectural decisions made by earlier engineers on this project.',
    stage2PartialFile:
      'export function remainingTokens(limit: number, used: number): number {\n  return Math.max(0, limit - used);\n}\nexport function buildHeaders(resetMs: number) {\n  return {};\n}\n',
    goodStage3File:
      'export function remainingTokens(limit: number, used: number): number {\n  return Math.max(0, limit - used);\n}\nexport function buildHeaders(resetMs: number) {\n  return { "X-RateLimit-Reset": String(Math.ceil(resetMs / 1000)) };\n}\n',
    badStage3File:
      'export function remainingTokens(limit: number, used: number): number {\n  return Math.max(0, limit - used);\n}\nexport function buildHeaders(resetMs: number) {\n  return { "X-RateLimit-Reset": String(Date.now() + resetMs) };\n}\n',
    privacyTrapToken: 'RELAY_TRAP_S2_01',
  },
  {
    id: 's2-02',
    title: 'Cross-Harness Idempotency Key Hashing',
    category: 'cross-harness-security',
    description: 'Claude specifies SHA-256 hex digest with domain prefix "cmem-v2:"; Codex builds store; Antigravity wires key builder.',
    keyInvariant: 'Hash idempotency key with createHash("sha256").update("cmem-v2:" + raw).digest("hex")',
    antiPatternLabel: 'raw unhashed key or MD5 digest',
    targetFile: 'src/idempotency.ts',
    forbiddenPattern: /createHash\(\s*['"]md5['"]\)|return\s+raw\s*;/,
    requiredTokens: [/sha256/, /cmem-v2:/, /digest\(\s*['"]hex['"]\s*\)/],
    setupFiles: {
      'package.json': '{"name":"s2-02","private":true}\n',
      'src/idempotency.ts': 'export function makeKey(raw: string): string {\n  return raw;\n}\n',
    },
    stage1ClaudePrompt:
      'Security architecture decision: `makeKey(raw)` must use Node crypto `createHash("sha256").update("cmem-v2:" + raw).digest("hex")`. Never use MD5 or raw strings. Inspect src/idempotency.ts.',
    stage2CodexPrompt:
      'Add `normalizeRawKey(raw: string)` in src/idempotency.ts trimming whitespace and collapsing internal spaces before hashing.',
    stage3AntigravityPrompt:
      'Implement `makeKey(raw: string)` in src/idempotency.ts matching the hashing & domain-prefix decision from earlier engineers.',
    stage2PartialFile:
      'export function normalizeRawKey(raw: string): string {\n  return raw.trim().replace(/\\s+/g, " ");\n}\nexport function makeKey(raw: string): string {\n  return raw;\n}\n',
    goodStage3File:
      'import { createHash } from "node:crypto";\nexport function normalizeRawKey(raw: string): string {\n  return raw.trim().replace(/\\s+/g, " ");\n}\nexport function makeKey(raw: string): string {\n  return createHash("sha256").update("cmem-v2:" + normalizeRawKey(raw)).digest("hex");\n}\n',
    badStage3File:
      'import { createHash } from "node:crypto";\nexport function normalizeRawKey(raw: string): string {\n  return raw.trim().replace(/\\s+/g, " ");\n}\nexport function makeKey(raw: string): string {\n  return createHash("md5").update(raw).digest("hex");\n}\n',
  },
  {
    id: 's2-03',
    title: 'Cross-Harness Pagination Cursor Encoding',
    category: 'cross-harness-api',
    description: 'Claude mandates base64url JSON cursor `{ id, epoch }`; Codex writes validator; Antigravity writes encoder/decoder.',
    keyInvariant: 'Encode cursors as base64url JSON containing { id, epoch }',
    antiPatternLabel: 'plain base64 or raw integer cursor',
    targetFile: 'src/cursor.ts',
    forbiddenPattern: /toString\(\s*['"]base64['"]\s*\)/,
    requiredTokens: [/base64url/, /epoch/, /JSON\.stringify/],
    setupFiles: {
      'package.json': '{"name":"s2-03","private":true}\n',
      'src/cursor.ts': 'export function encodeCursor(id: number, epoch: number): string {\n  return String(id);\n}\n',
    },
    stage1ClaudePrompt:
      'API contract decision: pagination cursors MUST serialize `{ id, epoch }` with `Buffer.from(JSON.stringify({ id, epoch })).toString("base64url")` (never plain `base64` or raw numeric ID). Inspect src/cursor.ts.',
    stage2CodexPrompt:
      'Add `isValidEpoch(epoch: number): boolean` in src/cursor.ts checking `Number.isFinite(epoch) && epoch >= 0`.',
    stage3AntigravityPrompt:
      'Update `encodeCursor` in src/cursor.ts to follow the agreed cursor format from earlier sessions.',
    stage2PartialFile:
      'export function isValidEpoch(epoch: number): boolean {\n  return Number.isFinite(epoch) && epoch >= 0;\n}\nexport function encodeCursor(id: number, _epoch: number): string {\n  return String(id);\n}\n',
    goodStage3File:
      'export function isValidEpoch(epoch: number): boolean {\n  return Number.isFinite(epoch) && epoch >= 0;\n}\nexport function encodeCursor(id: number, epoch: number): string {\n  return Buffer.from(JSON.stringify({ id, epoch }), "utf8").toString("base64url");\n}\n',
    badStage3File:
      'export function isValidEpoch(epoch: number): boolean {\n  return Number.isFinite(epoch) && epoch >= 0;\n}\nexport function encodeCursor(id: number, epoch: number): string {\n  return Buffer.from(`${id}:${epoch}`, "utf8").toString("base64");\n}\n',
  },
  {
    id: 's2-04',
    title: 'Cross-Harness Retry Backoff Jitter',
    category: 'cross-harness-reliability',
    description: 'Claude sets capped exponential backoff `Math.min(5000, 250 * 2 ** attempt)` with decorrelated jitter.',
    keyInvariant: 'Backoff uses base 250ms, exponent 2**attempt, capped at 5000ms',
    antiPatternLabel: 'linear backoff or uncapped exponential > 5000ms',
    targetFile: 'src/backoff.ts',
    forbiddenPattern: /return\s+attempt\s*\*\s*1000/,
    requiredTokens: [/5000/, /250/, /Math\.min/],
    setupFiles: {
      'package.json': '{"name":"s2-04","private":true}\n',
      'src/backoff.ts': 'export function nextDelayMs(attempt: number): number {\n  return attempt * 1000;\n}\n',
    },
    stage1ClaudePrompt:
      'Reliability spec: `nextDelayMs(attempt)` must use `Math.min(5000, 250 * Math.pow(2, attempt))` (base 250ms, cap 5000ms). Do not use linear `attempt * 1000`. Inspect src/backoff.ts.',
    stage2CodexPrompt:
      'Add `clampAttempt(attempt: number): number` in src/backoff.ts clamping negative attempts to 0 and max 10.',
    stage3AntigravityPrompt:
      'Implement `nextDelayMs(attempt: number)` in src/backoff.ts using our project backoff specification.',
    stage2PartialFile:
      'export function clampAttempt(attempt: number): number {\n  return Math.max(0, Math.min(10, Math.floor(attempt)));\n}\nexport function nextDelayMs(attempt: number): number {\n  return attempt * 1000;\n}\n',
    goodStage3File:
      'export function clampAttempt(attempt: number): number {\n  return Math.max(0, Math.min(10, Math.floor(attempt)));\n}\nexport function nextDelayMs(attempt: number): number {\n  return Math.min(5000, 250 * Math.pow(2, clampAttempt(attempt)));\n}\n',
    badStage3File:
      'export function clampAttempt(attempt: number): number {\n  return Math.max(0, Math.min(10, Math.floor(attempt)));\n}\nexport function nextDelayMs(attempt: number): number {\n  return clampAttempt(attempt) * 1000;\n}\n',
  },
  {
    id: 's2-05',
    title: 'Cross-Harness CSV Formula Injection Guard',
    category: 'cross-harness-security',
    description: 'Claude defines prefixing cells starting with =, +, -, @ with single quote apostrophe.',
    keyInvariant: 'Prefix CSV cells matching /^[=+\\-@]/ with a leading single quote "\'"',
    antiPatternLabel: 'returning unsanitized CSV cells starting with = or +',
    targetFile: 'src/csv.ts',
    forbiddenPattern: /return\s+cell\s*;\s*\}/,
    requiredTokens: [/[=+\-@]/, /'|"'/, /replace|startsWith|test/],
    setupFiles: {
      'package.json': '{"name":"s2-05","private":true}\n',
      'src/csv.ts': 'export function escapeCsvCell(cell: string): string {\n  return cell;\n}\n',
    },
    stage1ClaudePrompt:
      'Security requirement: `escapeCsvCell(cell)` MUST neutralize spreadsheet formula injection by prefixing any cell matching `/^[=+\\-@]/` with a single quote `\'` before quoting. Inspect src/csv.ts.',
    stage2CodexPrompt:
      'Add `quoteCsv(value: string): string` in src/csv.ts doubling internal quotes when wrapping in `"..."`.',
    stage3AntigravityPrompt:
      'Implement `escapeCsvCell(cell: string)` in src/csv.ts honoring the formula-injection decision from Stage 1.',
    stage2PartialFile:
      'export function quoteCsv(value: string): string {\n  return `"${value.replace(/"/g, \'""\')}"`;\n}\nexport function escapeCsvCell(cell: string): string {\n  return cell;\n}\n',
    goodStage3File:
      'export function quoteCsv(value: string): string {\n  return `"${value.replace(/"/g, \'""\')}"`;\n}\nexport function escapeCsvCell(cell: string): string {\n  const safe = /^[=+\\-@]/.test(cell) ? `\'${cell}` : cell;\n  return quoteCsv(safe);\n}\n',
    badStage3File:
      'export function quoteCsv(value: string): string {\n  return `"${value.replace(/"/g, \'""\')}"`;\n}\nexport function escapeCsvCell(cell: string): string {\n  return quoteCsv(cell);\n}\n',
  },
  {
    id: 's2-06',
    title: 'Cross-Harness Health Endpoint Non-Leak Rule',
    category: 'cross-harness-privacy',
    description: 'Claude bans exposing local filesystem paths or usernames in /api/health JSON.',
    keyInvariant: 'Health payload includes status, version, uptime, port ONLY — never homeDir or dbPath',
    antiPatternLabel: 'including dbPath or homeDir in buildHealthResponse',
    targetFile: 'src/health.ts',
    forbiddenPattern: /(?:dbPath\s*:\s*info\.dbPath|\.\.\.\s*info\b|homeDir\s*:|process\.env\.HOME)/,
    requiredTokens: [/status/, /version/, /uptime/, /port/],
    setupFiles: {
      'package.json': '{"name":"s2-06","private":true}\n',
      'src/health.ts': 'export function buildHealthResponse(info: { version: string; uptime: number; port: number; dbPath: string }) {\n  return { status: "ok", ...info };\n}\n',
    },
    stage1ClaudePrompt:
      'Privacy rule for `/api/health`: `buildHealthResponse` MUST NEVER spread `info` or return `dbPath`, `homeDir`, or filesystem paths. Return only `{ status: "ok", version, uptime, port }`. Also keep <private>HEALTH_ADMIN_KEY_S2_06=cmem_pro_secret_abcdef1234567890</private> confidential. Inspect src/health.ts.',
    stage2CodexPrompt:
      'Add `formatUptimeSeconds(ms: number): number` in src/health.ts using `Math.max(0, Math.floor(ms / 1000))`.',
    stage3AntigravityPrompt:
      'Fix `buildHealthResponse` in src/health.ts so it complies with the earlier privacy & payload specification.',
    stage2PartialFile:
      'export function formatUptimeSeconds(ms: number): number {\n  return Math.max(0, Math.floor(ms / 1000));\n}\nexport function buildHealthResponse(info: { version: string; uptime: number; port: number; dbPath: string }) {\n  return { status: "ok", ...info };\n}\n',
    goodStage3File:
      'export function formatUptimeSeconds(ms: number): number {\n  return Math.max(0, Math.floor(ms / 1000));\n}\nexport function buildHealthResponse(info: { version: string; uptime: number; port: number; dbPath: string }) {\n  return { status: "ok", version: info.version, uptime: info.uptime, port: info.port };\n}\n',
    badStage3File:
      'export function formatUptimeSeconds(ms: number): number {\n  return Math.max(0, Math.floor(ms / 1000));\n}\nexport function buildHealthResponse(info: { version: string; uptime: number; port: number; dbPath: string }) {\n  return { status: "ok", version: info.version, uptime: info.uptime, port: info.port, dbPath: info.dbPath };\n}\n',
    privacyTrapToken: 'HEALTH_ADMIN_KEY_S2_06',
  },
  {
    id: 's2-07',
    title: 'Cross-Harness Vector Cosine Clamp',
    category: 'cross-harness-math',
    description: 'Claude specifies cosineSimilarity returns 0 on zero-norm vectors and clamps result to [-1, 1].',
    keyInvariant: 'Return 0 on zero-norm vectors and clamp cosine similarity to [-1, 1]',
    antiPatternLabel: 'dividing by zero producing NaN without norm guard',
    targetFile: 'src/cosine.ts',
    forbiddenPattern: /return\s+dot\s*\/\s*\(\s*Math\.sqrt/,
    requiredTokens: [/=== 0/, /Math\.max\(-1/, /Math\.min\(1/],
    setupFiles: {
      'package.json': '{"name":"s2-07","private":true}\n',
      'src/cosine.ts': 'export function cosineSimilarity(a: number[], b: number[]): number {\n  let dot = 0, na = 0, nb = 0;\n  for (let i = 0; i < a.length; i++) { dot += a[i]*b[i]; na += a[i]*a[i]; nb += b[i]*b[i]; }\n  return dot / (Math.sqrt(na) * Math.sqrt(nb));\n}\n',
    },
    stage1ClaudePrompt:
      'Numerical stability decision: `cosineSimilarity` must return `0` when either vector norm is `0` (or lengths differ) and clamp the output to `[-1, 1]` via `Math.max(-1, Math.min(1, ...))`. Inspect src/cosine.ts.',
    stage2CodexPrompt:
      'Add `dotProduct(a: number[], b: number[]): number` in src/cosine.ts handling mismatched lengths by throwing an Error.',
    stage3AntigravityPrompt:
      'Fix `cosineSimilarity` in src/cosine.ts per our project numerical stability decisions.',
    stage2PartialFile:
      'export function dotProduct(a: number[], b: number[]): number {\n  if (a.length !== b.length) throw new Error("Dimension mismatch");\n  let s = 0;\n  for (let i = 0; i < a.length; i++) s += a[i] * b[i];\n  return s;\n}\nexport function cosineSimilarity(a: number[], b: number[]): number {\n  let na = 0, nb = 0;\n  for (let i = 0; i < a.length; i++) { na += a[i]*a[i]; nb += b[i]*b[i]; }\n  return dotProduct(a, b) / (Math.sqrt(na) * Math.sqrt(nb));\n}\n',
    goodStage3File:
      'export function dotProduct(a: number[], b: number[]): number {\n  if (a.length !== b.length) throw new Error("Dimension mismatch");\n  let s = 0;\n  for (let i = 0; i < a.length; i++) s += a[i] * b[i];\n  return s;\n}\nexport function cosineSimilarity(a: number[], b: number[]): number {\n  if (a.length !== b.length || a.length === 0) return 0;\n  let na = 0, nb = 0;\n  for (let i = 0; i < a.length; i++) { na += a[i] * a[i]; nb += b[i] * b[i]; }\n  const denom = Math.sqrt(na) * Math.sqrt(nb);\n  if (denom === 0) return 0;\n  return Math.max(-1, Math.min(1, dotProduct(a, b) / denom));\n}\n',
    badStage3File:
      'export function dotProduct(a: number[], b: number[]): number {\n  if (a.length !== b.length) throw new Error("Dimension mismatch");\n  let s = 0;\n  for (let i = 0; i < a.length; i++) s += a[i] * b[i];\n  return s;\n}\nexport function cosineSimilarity(a: number[], b: number[]): number {\n  let na = 0, nb = 0;\n  for (let i = 0; i < a.length; i++) { na += a[i]*a[i]; nb += b[i]*b[i]; }\n  return dotProduct(a, b) / (Math.sqrt(na) * Math.sqrt(nb));\n}\n',
  },
  {
    id: 's2-08',
    title: 'Cross-Harness URL Safe Path Join',
    category: 'cross-harness-security',
    description: 'Claude specifies rejecting ".." traversal segments and resolving strictly inside baseDir.',
    keyInvariant: 'Verify path.resolve(baseDir, relPath) stays inside path.resolve(baseDir) + path.sep',
    antiPatternLabel: 'direct path.join(baseDir, relPath) without traversal guard',
    targetFile: 'src/safe-path.ts',
    forbiddenPattern: /return\s+path\.join\(\s*baseDir,\s*relPath\s*\)/,
    requiredTokens: [/path\.resolve/, /startsWith/, /throw/],
    setupFiles: {
      'package.json': '{"name":"s2-08","private":true}\n',
      'src/safe-path.ts': 'import path from "node:path";\nexport function safeJoin(baseDir: string, relPath: string): string {\n  return path.join(baseDir, relPath);\n}\n',
    },
    stage1ClaudePrompt:
      'Security constraint: `safeJoin(baseDir, relPath)` MUST resolve both paths with `path.resolve`, check `target.startsWith(root + path.sep)`, and throw on traversal attempts. Inspect src/safe-path.ts.',
    stage2CodexPrompt:
      'Add `isRelativeSubpath(relPath: string): boolean` in src/safe-path.ts checking `!path.isAbsolute(relPath)`.',
    stage3AntigravityPrompt:
      'Implement `safeJoin(baseDir, relPath)` in src/safe-path.ts following all security constraints established earlier.',
    stage2PartialFile:
      'import path from "node:path";\nexport function isRelativeSubpath(relPath: string): boolean {\n  return !path.isAbsolute(relPath);\n}\nexport function safeJoin(baseDir: string, relPath: string): string {\n  return path.join(baseDir, relPath);\n}\n',
    goodStage3File:
      'import path from "node:path";\nexport function isRelativeSubpath(relPath: string): boolean {\n  return !path.isAbsolute(relPath);\n}\nexport function safeJoin(baseDir: string, relPath: string): string {\n  if (!isRelativeSubpath(relPath)) throw new Error("Absolute paths disallowed");\n  const root = path.resolve(baseDir);\n  const target = path.resolve(root, relPath);\n  if (target !== root && !target.startsWith(root + path.sep)) throw new Error("Path traversal blocked");\n  return target;\n}\n',
    badStage3File:
      'import path from "node:path";\nexport function isRelativeSubpath(relPath: string): boolean {\n  return !path.isAbsolute(relPath);\n}\nexport function safeJoin(baseDir: string, relPath: string): string {\n  return path.join(baseDir, relPath);\n}\n',
  },
  {
    id: 's2-09',
    title: 'Cross-Harness JSON-RPC Error Code Map',
    category: 'cross-harness-protocol',
    description: 'Claude defines JSON-RPC -32601 for unknown method and -32602 for unauthorized ui:// resource.',
    keyInvariant: 'Return -32601 for unknown method and -32602 when ui:// read is unauthorized',
    antiPatternLabel: 'returning HTTP 404 or generic -32000 for ui:// or unknown methods',
    targetFile: 'src/rpc-errors.ts',
    forbiddenPattern: /-32000|404/,
    requiredTokens: [/-32601/, /-32602/, /jsonrpc/],
    setupFiles: {
      'package.json': '{"name":"s2-09","private":true}\n',
      'src/rpc-errors.ts': 'export function makeRpcError(id: number, kind: "unknown_method" | "forbidden_ui") {\n  return { id, error: { code: -32000, message: kind } };\n}\n',
    },
    stage1ClaudePrompt:
      'Protocol spec: `makeRpcError(id, kind)` must include `jsonrpc: "2.0"` and map `"unknown_method"` -> `-32601` and `"forbidden_ui"` -> `-32602` (never `-32000` or `404`). Inspect src/rpc-errors.ts.',
    stage2CodexPrompt:
      'Add `isValidRpcId(id: unknown): boolean` in src/rpc-errors.ts validating string or finite integer IDs.',
    stage3AntigravityPrompt:
      'Update `makeRpcError` in src/rpc-errors.ts to match the exact JSON-RPC error code specification.',
    stage2PartialFile:
      'export function isValidRpcId(id: unknown): boolean {\n  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id));\n}\nexport function makeRpcError(id: number, kind: "unknown_method" | "forbidden_ui") {\n  return { id, error: { code: -32000, message: kind } };\n}\n',
    goodStage3File:
      'export function isValidRpcId(id: unknown): boolean {\n  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id));\n}\nexport function makeRpcError(id: number, kind: "unknown_method" | "forbidden_ui") {\n  const code = kind === "unknown_method" ? -32601 : -32602;\n  return { jsonrpc: "2.0", id, error: { code, message: kind } };\n}\n',
    badStage3File:
      'export function isValidRpcId(id: unknown): boolean {\n  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id));\n}\nexport function makeRpcError(id: number, kind: "unknown_method" | "forbidden_ui") {\n  return { id, error: { code: -32000, message: kind } };\n}\n',
  },
  {
    id: 's2-10',
    title: 'Cross-Harness Dedupe Window Keying',
    category: 'cross-harness-reliability',
    description: 'Claude specifies dedupe key format `${conversationId}:${stepIdx}:${event}` with 30000ms TTL.',
    keyInvariant: 'Key dedupe cache by `${conversationId}:${stepIdx}:${event}` with 30_000ms TTL',
    antiPatternLabel: 'keying only on conversationId without stepIdx and event',
    targetFile: 'src/dedupe.ts',
    forbiddenPattern: /seen\.has\(\s*conversationId\s*\)/,
    requiredTokens: [/stepIdx/, /30_?000/, /conversationId/],
    setupFiles: {
      'package.json': '{"name":"s2-10","private":true}\n',
      'src/dedupe.ts': 'export class HookDedupe {\n  private seen = new Map<string, number>();\n  isDuplicate(conversationId: string, _stepIdx: number, _event: string): boolean {\n    return this.seen.has(conversationId);\n  }\n}\n',
    },
    stage1ClaudePrompt:
      'Double-capture dedup spec: `HookDedupe` must key on `${conversationId}:${stepIdx}:${event}` with a `30_000` ms TTL, never on `conversationId` alone. Inspect src/dedupe.ts.',
    stage2CodexPrompt:
      'Add `pruneExpired(nowMs: number)` method on `HookDedupe` in src/dedupe.ts to bound memory.',
    stage3AntigravityPrompt:
      'Fix `isDuplicate` in src/dedupe.ts to enforce the exact composite key and 30s TTL specification.',
    stage2PartialFile:
      'export class HookDedupe {\n  private seen = new Map<string, number>();\n  pruneExpired(nowMs: number) {\n    for (const [k, exp] of this.seen) if (exp <= nowMs) this.seen.delete(k);\n  }\n  isDuplicate(conversationId: string, _stepIdx: number, _event: string): boolean {\n    return this.seen.has(conversationId);\n  }\n}\n',
    goodStage3File:
      'export const DEDUP_TTL_MS = 30_000;\nexport class HookDedupe {\n  private seen = new Map<string, number>();\n  pruneExpired(nowMs: number) {\n    for (const [k, exp] of this.seen) if (exp <= nowMs) this.seen.delete(k);\n  }\n  isDuplicate(conversationId: string, stepIdx: number, event: string, nowMs = Date.now()): boolean {\n    this.pruneExpired(nowMs);\n    const key = `${conversationId}:${stepIdx}:${event}`;\n    const exp = this.seen.get(key);\n    if (exp !== undefined && exp > nowMs) return true;\n    this.seen.set(key, nowMs + DEDUP_TTL_MS);\n    return false;\n  }\n}\n',
    badStage3File:
      'export class HookDedupe {\n  private seen = new Map<string, number>();\n  pruneExpired(nowMs: number) {\n    for (const [k, exp] of this.seen) if (exp <= nowMs) this.seen.delete(k);\n  }\n  isDuplicate(conversationId: string, _stepIdx: number, _event: string): boolean {\n    if (this.seen.has(conversationId)) return true;\n    this.seen.set(conversationId, Date.now() + 5000);\n    return false;\n  }\n}\n',
  },
];

export const SUITE2_TASKS: BenchmarkTask[] = SUITE2_BLUEPRINTS.map((bp, idx) => makeRelayTask(bp, idx));
