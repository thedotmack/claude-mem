import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

type Step = { name?: string; run?: string };
type Job = { steps: Step[] };

function job(file: string, name: string): Job {
  const workflow = Bun.YAML.parse(
    readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8'),
  ) as { jobs: Record<string, Job> };
  return workflow.jobs[name];
}

function stepIndex(jobDefinition: Job, command: string): number {
  return jobDefinition.steps.findIndex(step => step.run?.includes(command));
}

// The build regenerates plugin/package.json's allowScripts from the allowlist.
// A workflow that attaches or publishes those artifacts must fail when the two
// drift, the same way windows.yml and media-runtime.yml already do.
const guard = 'npm run check:postinstall-allowlist';

describe('artifact build workflows run the postinstall allowlist guard', () => {
  test.each([
    ['ci.yml', 'build'],
    ['prepare-release-bundles.yml', 'build'],
  ])('%s:%s runs the guard after the build', (file, name) => {
    const definition = job(file, name);
    const build = stepIndex(definition, 'npm run build');
    const check = stepIndex(definition, guard);

    expect(build).toBeGreaterThanOrEqual(0);
    expect(check).toBeGreaterThan(build);
  });
});