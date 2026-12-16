import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const RECOVERY_DIR = join(REPO_ROOT, 'src/services/recovery');

describe('recovery architecture invariants', () => {
  test('recovery_module_has_no_eval_dynamic_vm_or_network_llm_imports', () => {
    const files = readdirSync(RECOVERY_DIR).filter(name => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = readFileSync(join(RECOVERY_DIR, file), 'utf8');
      expect(content).not.toMatch(/\beval\s*\(/);
      expect(content).not.toMatch(/\bnew\s+Function\b/);
      expect(content).not.toMatch(/from\s+['"](?:node:)?vm['"]/);
      expect(content).not.toMatch(/\bfetch\s*\(/);
      expect(content).not.toMatch(/from\s+['"]@anthropic-ai\//);
    }
  });

  test('worker_service_never_invokes_recovery_on_boot_paths', () => {
    const workerService = readFileSync(join(REPO_ROOT, 'src/services/worker-service.ts'), 'utf8');
    const recoveryRefs = workerService.match(/recovery\/cli/g) ?? [];
    expect(recoveryRefs.length).toBe(1);
    expect(workerService).toContain("if (command === 'work-state-recover')");
  });
});
