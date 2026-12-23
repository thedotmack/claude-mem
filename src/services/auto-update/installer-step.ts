import { lstatSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  AUTO_UPDATE_INSTALLER_FOLDER_NAME, INSTALLER_STEPS, STEP_RUN_ENV,
  isInstallerStep, isInstallRunByAutoUpdate, type InstallerStep,
} from '../../shared/auto-update-install-run.js';
import { isErrorTelemetryEnabled, loadTelemetryConfig, resolveTelemetryConsent } from '../telemetry/consent.js';

function allowed(): boolean {
  return isErrorTelemetryEnabled(process.env) && resolveTelemetryConsent(process.env, loadTelemetryConfig());
}

function marker(run: string, step: InstallerStep): string {
  return join(run, '.cmem-failed-' + step);
}

/**
 * One empty marker in the supervisor's fresh private run directory. The
 * supervisor cleans up that entire directory as usual. Never parse stderr,
 * the install error file, or an attempt log. Diagnostics cannot fail an update.
 */
export function noteInstallerFailure(step: InstallerStep): void {
  try {
    if (!isInstallRunByAutoUpdate() || !isInstallerStep(step)) return;
    const run = process.cwd();
    if (basename(run) !== process.env[STEP_RUN_ENV]
      || basename(dirname(run)) !== AUTO_UPDATE_INSTALLER_FOLDER_NAME || !allowed()) return;
    writeFileSync(marker(run, step), '', { flag: 'wx', mode: 0o600 });
  } catch { /* Missing marker leaves the original failure intact. */ }
}

export function readInstallerFailure(run: string): InstallerStep | undefined {
  try {
    if (!allowed() || !lstatSync(run).isDirectory()) return;
    let found: InstallerStep | undefined;
    for (const step of INSTALLER_STEPS) {
      const entry = lstatSync(marker(run, step), { throwIfNoEntry: false });
      if (!entry) continue;
      if (found || !entry.isFile() || entry.size !== 0 || entry.nlink !== 1) return;
      found = step;
    }
    return found;
  } catch { return; }
}
