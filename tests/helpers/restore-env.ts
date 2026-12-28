/**
 * Put process.env back to a saved copy, in place. Assigning a plain copy to
 * `process.env` disconnects it from the real environment, so TZ and TMPDIR set
 * by any later test file of the same `bun test` run stop having an effect.
 */
export function restoreEnv(saved: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
  Object.assign(process.env, saved);
}
