import * as p from '@clack/prompts';
import { parseArgs } from 'node:util';
import { npmPackagePluginDirectory } from '../utils/paths.js';
import { DevinProvisioner, readDevinPlugin } from './devin-cloud-provision.js';

// How long `connect` waits for Devin's snapshot build before it stops waiting,
// says the build is still running and exits 2; the build itself continues.
// Not measured: a ceiling for an interactive command, not a build-time estimate.
const BUILD_WAIT_MS = 10 * 60_000;
// Gap between build-status polls, to keep the wait to at most 60 Devin API calls.
const BUILD_POLL_INTERVAL_MS = 10_000;
const DEVIN_CONNECT_PREVIEW_NOTICE = 'Preview: this command follows Devin\'s published API schema and has not yet been verified against a live Devin organization. The manual setup in the Devin integration docs is the verified path.';

export const DEVIN_CONNECT_HELP = 'npx claude-mem devin connect [--org <org-id>] [--dry-run] [--yes] [--no-wait]\n' +
  'npx claude-mem devin connect --status <build-id> [--org <org-id>]\n' +
  'Install Claude-Mem in an entire Devin organization, including Bots and child agents.\n' +
  'Use an organization-scoped Devin API key and a shared Claude-Mem account.\n' +
  'For automation, provide DEVIN_API_KEY and CLAUDE_MEM_CLOUD_SYNC_TOKEN through a secret manager.';

async function secret(label: string, configured: string | undefined, interactive: boolean, prefix: string): Promise<string | undefined> {
  if (configured?.trim()) {
    if (!configured.trim().startsWith(prefix)) throw new Error(label + ' has an invalid format.');
    return configured.trim();
  }
  if (!interactive) throw new Error(label + ' is required via a secret environment variable in non-interactive mode.');
  const result = await p.password({
    message: label,
    validate: value => value?.trim().startsWith(prefix) ? undefined : 'Expected a key beginning with ' + prefix,
  });
  return p.isCancel(result) ? undefined : result.trim();
}

export async function runDevinConnect(argv: string[]): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv, options: {
        org: { type: 'string' }, 'dry-run': { type: 'boolean' },
        yes: { type: 'boolean' }, 'no-wait': { type: 'boolean' }, status: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch {
    console.error(DEVIN_CONNECT_HELP);
    return 1;
  }
  if (values.help) {
    console.log(DEVIN_CONNECT_HELP);
    return 0;
  }
  const statusBuildId = values.status?.trim();
  if (values.status !== undefined && (!statusBuildId || values.yes || values['no-wait'] || values['dry-run'])) {
    console.error('--status requires a build ID and cannot be combined with --yes, --no-wait, or --dry-run.');
    return 1;
  }
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!interactive && !values.yes && !values['dry-run'] && !statusBuildId) {
    console.error('Use --yes to authorize organization-wide setup in a non-interactive shell.');
    return 1;
  }
  let provisioningStarted = false;
  try {
    console.log(statusBuildId ? 'Check the Devin environment build' : 'Connect Claude-Mem to Devin\nGet your organization API key from Devin Settings → Service users.');
    const key = await secret('Devin organization API key', process.env.DEVIN_API_KEY, interactive, 'cog_');
    if (!key) return 1;
    const provisioner = new DevinProvisioner(key);
    const requestedOrg = values.org || process.env.DEVIN_ORG_ID;
    if (statusBuildId) {
      const build = await provisioner.checkBuild(statusBuildId, requestedOrg);
      console.log('Devin environment build status: ' + build.status);
      if (build.status === 'succeeded') {
        console.log('Start a fresh Devin session or Bot child session to verify capture and recall.');
        return 0;
      }
      return ['pending', 'running'].includes(build.status) ? 2 : 1;
    }
    const plan = await provisioner.plan(readDevinPlugin(npmPackagePluginDirectory()), requestedOrg);
    console.log(DEVIN_CONNECT_PREVIEW_NOTICE);
    console.log('Organization: ' + plan.orgId);
    console.log('Claude-Mem version: ' + plan.plugin.version);
    console.log(plan.secretExists ? 'Reusing the existing organization Cloud Sync secret.' : 'A new shared Cloud Sync secret will be added.');
    console.log(plan.blueprint ? 'Preserving existing environment settings; adding or updating the managed Claude-Mem setup.' : 'Creating the organization environment blueprint.');
    console.log(plan.bundle ? 'Updating the Claude-Mem plugin at its current revision.' : 'Installing the official Claude-Mem organization plugin.');
    console.log('This enables shared memory for every authorized session and Bot in this Devin organization. Use a dedicated shared Claude-Mem account, not your personal memory account.');
    if (values['dry-run']) {
      console.log('Preview only — nothing was changed.');
      return 0;
    }
    if (!values.yes) {
      const approve = await p.confirm({ message: 'Enable organization-wide Claude-Mem and install or replace its official plugin?', initialValue: false });
      if (p.isCancel(approve) || !approve) return 1;
    }
    let syncKey: string | undefined;
    if (!plan.secretExists) {
      console.log('Get the shared account key at https://cmem.ai/pro/key');
      syncKey = await secret('Shared Claude-Mem key', process.env.CLAUDE_MEM_CLOUD_SYNC_TOKEN, interactive, 'cm_pro_');
      if (!syncKey) return 1;
    }
    provisioningStarted = true;
    let build = await provisioner.apply(plan, syncKey, message => console.log(message + '…'));
    if (!build.build_id) throw new Error('Devin did not return a build ID. Check the Environment page.');
    console.log('Devin build: ' + build.build_id);
    if (!values['no-wait']) {
      const deadline = Date.now() + BUILD_WAIT_MS;
      while (['pending', 'running'].includes(build.status) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, BUILD_POLL_INTERVAL_MS));
        build = await provisioner.buildStatus(plan.orgId, build.build_id);
      }
    }
    if (build.status === 'succeeded') {
      console.log('Devin environment built successfully. Start a new Devin session or Bot conversation to verify memory capture and recall.');
      console.log('A successful build alone does not verify live Cloud Sync or agent recall.');
      return 0;
    }
    if (['pending', 'running'].includes(build.status)) {
      console.log('Setup submitted. The Devin environment build is still ' + build.status + '. Check Settings → Environment before starting a new session.');
      console.log('Check progress with: npx claude-mem devin connect --status ' + build.build_id);
      return values['no-wait'] ? 0 : 2;
    }
    console.error('Devin environment build status: ' + build.status + '. Check its build log in Settings → Environment.');
    return 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Devin setup could not complete.');
    if (provisioningStarted) console.error('Setup may be partially applied. Rerun with --dry-run to inspect it before retrying.');
    return 1;
  }
}
