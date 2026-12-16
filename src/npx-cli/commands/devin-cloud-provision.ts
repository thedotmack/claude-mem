/**
 * Organization-wide Devin setup using Cognition's published v3/v3beta1 APIs.
 * This module is deliberately independent of prompts and CLI state so the
 * integrations dashboard can eventually use the same provisioning contract.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, parseDocument } from 'yaml';

const API = 'https://api.devin.ai';
// Bounds on calls to Devin and cmem.ai. Neither service documents a client
// timeout, and none of these values comes from a measurement: each exists so a
// setup that stops answering fails loudly with a retry message instead of
// hanging the shell.
// One Devin API call (JSON). Writes such as the plugin upload are the slowest.
const DEVIN_API_TIMEOUT_MS = 60_000;
// One small download or validation request (presigned blueprint, cmem.ai key check).
const SMALL_REQUEST_TIMEOUT_MS = 30_000;
// Loop protection for a list endpoint whose cursor never ends: 1000 pages of
// 100 items is far beyond any organization's secrets or plugin bundles, so
// hitting it means a broken cursor and the listing throws instead of spinning.
const MAX_LIST_PAGES = 1000;
export const SYNC_SECRET = 'CLAUDE_MEM_CLOUD_SYNC_TOKEN';
const MARKER_START = '# BEGIN CLAUDE-MEM DEVIN MANAGED';
const MARKER_END = '# END CLAUDE-MEM DEVIN MANAGED';
const INIT = "(\n  set -e\n  if [ -s \"$HOME/.nvm/nvm.sh\" ]; then\n    . \"$HOME/.nvm/nvm.sh\"\n    nvm install 22\n    nvm use 22\n  fi\n  CI=1 npx -y claude-mem@__CMEM_VERSION__ install --ide claude-code --provider claude --no-auto-start </dev/null\n) || exit $?";
const MAINTENANCE = "if [ -z \"$CLAUDE_MEM_CLOUD_SYNC_TOKEN\" ]; then\n  echo \"Claude-Mem: missing organization Cloud Sync secret\" >&2\n  exit 1\nfi\npython3 - <<'PY'\nimport json, os, tempfile, urllib.request\np = os.path.expanduser('~/.claude-mem/settings.json')\ns = json.load(open(p)) if os.path.exists(p) else {}\ne = os.environ\ntoken = e['CLAUDE_MEM_CLOUD_SYNC_TOKEN'].strip()\nuser_id = e.get('CLAUDE_MEM_CLOUD_SYNC_USER_ID', '').strip()\ntry:\n    req = urllib.request.Request('https://cmem.ai/api/pro/validate-setup', data=json.dumps({'setup_token': token}).encode(), headers={'Content-Type': 'application/json'})\n    config = json.load(urllib.request.urlopen(req, timeout=30))['config']\n    if user_id and user_id != config['user_id']:\n        raise ValueError('account mismatch')\n    user_id = config['user_id']\n    plan = config['plan_tier']\n    if not user_id or not plan:\n        raise ValueError('missing account information')\nexcept Exception as err:\n    raise SystemExit('Claude-Mem: could not validate Cloud Sync credentials (' + type(err).__name__ + ')')\ns.update({\n  'CLAUDE_MEM_CLOUD_SYNC_TOKEN': token,\n  'CLAUDE_MEM_CLOUD_SYNC_USER_ID': user_id,\n  'CLAUDE_MEM_CLOUD_SYNC_HUB_URL': e.get('CLAUDE_MEM_CLOUD_SYNC_HUB_URL', '').strip() or 'https://sync.cmem.ai',\n  'CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID': '',\n  'CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME': 'devin-cloud',\n  'CLAUDE_MEM_PRO_TRIAL_STATE': 'active',\n  'CLAUDE_MEM_PRO_PLAN': plan,\n  'CLAUDE_MEM_PRO_FALLBACK_AT': '',\n  'CLAUDE_MEM_PROVIDER': 'openrouter',\n  'CLAUDE_MEM_OPENROUTER_BASE_URL': 'https://cmem.ai/api/inference/v1',\n  'CLAUDE_MEM_OPENROUTER_MODEL': 'cmem-observer',\n  'CLAUDE_MEM_OPENROUTER_API_KEY': e.get('CLAUDE_MEM_PRO_MEMORY_KEY') or e['CLAUDE_MEM_CLOUD_SYNC_TOKEN'],\n  'CLAUDE_MEM_PRO_MEMORY_KEY': '', 'CLAUDE_MEM_PRO_MEMORY_BASE_URL': '', 'CLAUDE_MEM_PRO_MEMORY_MODEL': '',\n})\nos.makedirs(os.path.dirname(p), exist_ok=True)\nfd, temp = tempfile.mkstemp(dir=os.path.dirname(p), prefix='.settings-')\ntry:\n    with os.fdopen(fd, 'w') as f: json.dump(s, f, indent=2)\n    os.replace(temp, p)\nfinally:\n    if os.path.exists(temp): os.unlink(temp)\nPY";

// Match only the exact previously documented manual recipe when upgrading it.
const LEGACY_INIT = "source ~/.nvm/nvm.sh\nnvm install 22\nnvm alias default 22\n# --ide claude-code only selects where the runtime files go; Claude Code is not installed.\nCI=1 npx -y claude-mem@latest install --ide claude-code --provider claude --no-auto-start </dev/null";
const LEGACY_MAINTENANCE = "if [ -n \"$CLAUDE_MEM_CLOUD_SYNC_TOKEN\" ]; then\npython3 - <<'PY'\nimport json, os, urllib.request\np = os.path.expanduser('~/.claude-mem/settings.json')\ns = json.load(open(p)) if os.path.exists(p) else {}\ne = os.environ\ntoken = e['CLAUDE_MEM_CLOUD_SYNC_TOKEN'].strip()\nuser_id = e.get('CLAUDE_MEM_CLOUD_SYNC_USER_ID', '').strip()\nif not user_id:\n    try:\n        req = urllib.request.Request('https://cmem.ai/api/pro/validate-setup', data=json.dumps({'setup_token': token}).encode(), headers={'Content-Type': 'application/json'})\n        user_id = json.load(urllib.request.urlopen(req, timeout=30))['config']['user_id']\n    except Exception as err:\n        print(f'claude-mem: could not look up the cmem.ai user id ({type(err).__name__}); cloud sync stays off')\ns.update({\n  'CLAUDE_MEM_CLOUD_SYNC_TOKEN': token,\n  'CLAUDE_MEM_CLOUD_SYNC_USER_ID': user_id,\n  'CLAUDE_MEM_CLOUD_SYNC_HUB_URL': e.get('CLAUDE_MEM_CLOUD_SYNC_HUB_URL', '').strip() or 'https://sync.cmem.ai',\n  'CLAUDE_MEM_CLOUD_SYNC_DEVICE_ID': '',\n  'CLAUDE_MEM_CLOUD_SYNC_DEVICE_NAME': 'devin-cloud',\n  'CLAUDE_MEM_PRO_TRIAL_STATE': 'active',\n  'CLAUDE_MEM_PRO_PLAN': e.get('CLAUDE_MEM_PRO_PLAN', 'pro'),\n  'CLAUDE_MEM_PRO_FALLBACK_AT': '',\n  'CLAUDE_MEM_PROVIDER': 'openrouter',\n  'CLAUDE_MEM_OPENROUTER_BASE_URL': 'https://cmem.ai/api/inference/v1',\n  'CLAUDE_MEM_OPENROUTER_MODEL': 'cmem-observer',\n  'CLAUDE_MEM_OPENROUTER_API_KEY': e.get('CLAUDE_MEM_PRO_MEMORY_KEY') or e['CLAUDE_MEM_CLOUD_SYNC_TOKEN'],\n  'CLAUDE_MEM_PRO_MEMORY_KEY': '', 'CLAUDE_MEM_PRO_MEMORY_BASE_URL': '', 'CLAUDE_MEM_PRO_MEMORY_MODEL': '',\n})\nos.makedirs(os.path.dirname(p), exist_ok=True)\nfd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)\nwith os.fdopen(fd, 'w') as f: json.dump(s, f, indent=2)\nPY\nfi";

type PluginFile = { path: string; content: string; is_binary?: boolean };
type Blueprint = { blueprint_id: string; type: string };
type Secret = { key: string | null };
type Bundle = { bundle_id: string; revision_token: string };
type Build = { build_id: string; status: string; pinned?: boolean };
type Page<T> = { items: T[]; has_next_page?: boolean; end_cursor?: string | null };

export interface PluginPackage {
  version: string;
  files: PluginFile[];
}

export function readDevinPlugin(root: string): PluginPackage {
  const files: PluginFile[] = [];
  const read = (relative: string) => {
    const bytes = readFileSync(join(root, relative));
    try {
      files.push({ path: relative, content: new TextDecoder('utf-8', { fatal: true }).decode(bytes) });
    } catch {
      files.push({ path: relative, content: bytes.toString('base64'), is_binary: true });
    }
  };
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const relative = dir + '/' + entry.name;
      if (entry.isDirectory()) walk(relative);
      else if (entry.isFile()) read(relative);
      else throw new Error('Unexpected link or special file in Devin plugin.');
    }
  };
  for (const file of ['.devin-plugin/plugin.json', 'hooks.json', 'devin.mcp.json']) read(file);
  walk('skills');
  const manifest = JSON.parse(files[0].content);
  if (manifest.name !== 'claude-mem' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(manifest.version)) {
    throw new Error('Invalid bundled Devin plugin manifest.');
  }
  return { version: manifest.version, files };
}

export function buildDevinBlueprint(previous: string, version: string): string {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error('Invalid runtime version.');
  const document = parseDocument(previous);
  if (document.errors.length || (document.contents && !isMap(document.contents))) {
    throw new Error('Existing Devin blueprint is not a valid YAML mapping. No changes made.');
  }
  let changed = false;
  for (const [field, script, legacy] of [
    ['initialize', INIT.replace('__CMEM_VERSION__', version), LEGACY_INIT],
    ['maintenance', MAINTENANCE, LEGACY_MAINTENANCE],
  ] as const) {
    const raw = document.get(field);
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      throw new Error('Existing Devin ' + field + ' must be a shell script. No changes made.');
    }
    const old = typeof raw === 'string' ? raw : '';
    const start = old.indexOf(MARKER_START);
    const end = old.indexOf(MARKER_END);
    const block = MARKER_START + '\n' + script + '\n' + MARKER_END;
    let next: string;
    if (start >= 0 || end >= 0) {
      if (start < 0 || end < start || old.indexOf(MARKER_START, start + 1) >= 0 || old.indexOf(MARKER_END, end + 1) >= 0) {
        throw new Error('Existing Claude-Mem managed blueprint markers are invalid. No changes made.');
      }
      next = old.slice(0, start) + block + old.slice(end + MARKER_END.length);
    } else if (old.includes(legacy) && old.indexOf(legacy) === old.lastIndexOf(legacy)) {
      // Replace only the known recipe, not unrelated environment commands.
      next = old.replace(legacy, block);
    } else {
      // Never append a second installation over the original manual integration.
      if (/claude-mem|CLAUDE_MEM_CLOUD_SYNC_TOKEN/.test(old)) {
        throw new Error('Existing manual Claude-Mem blueprint found. Keep it as-is or remove its old setup block before running connect.');
      }
      next = (old.trimEnd() ? old.trimEnd() + '\n\n' : '') + block + '\n';
    }
    if (next !== old) {
      document.set(field, next);
      changed = true;
    }
  }
  return changed ? document.toString() : previous;
}

export interface DevinPlan {
  orgId: string;
  secretExists: boolean;
  bundle?: Bundle;
  blueprint?: Blueprint;
  previousYaml: string;
  nextYaml: string;
  plugin: PluginPackage;
}

export class DevinProvisioner {
  constructor(private readonly key: string, private readonly transport: typeof fetch = fetch) {}

  private async json<T>(method: string, path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.transport(API + path, {
        method,
        headers: { Authorization: 'Bearer ' + this.key, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(DEVIN_API_TIMEOUT_MS),
      });
    } catch {
      throw new Error('Could not reach Devin API (' + method + ' ' + path.split('?')[0] + '). Retry when connected.');
    }
    if (!response.ok) {
      // Never print raw responses: they may contain credentials or blueprint content.
      throw new Error('Devin API returned HTTP ' + response.status + ' (' + method + ' ' + path.split('?')[0] + '). Check organization permissions and retry.');
    }
    try { return await response.json() as T; }
    catch { throw new Error('Devin returned an invalid API response.'); }
  }

  private async all<T>(path: string): Promise<T[]> {
    const items: T[] = [];
    const cursors = new Set<string>();
    let cursor = '';
    do {
      const page = await this.json<Page<T>>('GET', path + '?first=100' + (cursor ? '&after=' + encodeURIComponent(cursor) : ''));
      if (!Array.isArray(page.items)) throw new Error('Unexpected Devin list response.');
      items.push(...page.items);
      if (!page.has_next_page) return items;
      if (!page.end_cursor || cursors.has(page.end_cursor)) throw new Error('Invalid Devin pagination cursor.');
      cursor = page.end_cursor;
      cursors.add(cursor);
    } while (cursors.size < MAX_LIST_PAGES);
    throw new Error('Devin listing exceeded its safety bound.');
  }

  private async yamlFor(org: string, id: string): Promise<string> {
    const { url } = await this.json<{ url: string }>('GET', org + '/snapshot-setup/blueprints/' + encodeURIComponent(id) + '/contents');
    try {
      if (new URL(url).protocol !== 'https:') throw new Error();
      // Presigned downloads do not need (and must not receive) the Devin API key.
      const response = await this.transport(url, { redirect: 'error', signal: AbortSignal.timeout(SMALL_REQUEST_TIMEOUT_MS) });
      if (!response.ok) throw new Error();
      return await response.text();
    } catch { throw new Error('Could not download existing Devin blueprint.'); }
  }

  async resolveOrganization(requestedOrg?: string): Promise<string> {
    const self = await this.json<{ org_id?: string | null }>('GET', '/v3/self');
    const orgId = requestedOrg || self.org_id;
    if (!orgId || !/^org-[\w-]+$/.test(orgId)) throw new Error('Use an organization-scoped Devin API key or specify --org <org-id>.');
    if (self.org_id && self.org_id !== orgId) throw new Error('Devin API key belongs to a different organization.');
    return orgId;
  }

  async plan(plugin: PluginPackage, requestedOrg?: string): Promise<DevinPlan> {
    const orgId = await this.resolveOrganization(requestedOrg);
    const org = '/v3/organizations/' + encodeURIComponent(orgId);
    const beta = '/v3beta1/organizations/' + encodeURIComponent(orgId);
    const [secrets, bundles, blueprints] = await Promise.all([
      this.all<Secret>(org + '/secrets'),
      this.all<Bundle>(beta + '/managed-plugins/bundles'),
      this.json<{ data: Blueprint[] }>('GET', org + '/snapshot-setup/blueprints'),
    ]);
    if (!Array.isArray(blueprints.data)) throw new Error('Unexpected Devin blueprint list.');
    const orgBlueprints = blueprints.data.filter(b => b.type === 'org');
    if (orgBlueprints.length > 1) throw new Error('Multiple organization blueprints found; cannot select one safely.');
    const blueprint = orgBlueprints[0];
    const previousYaml = blueprint ? await this.yamlFor(org, blueprint.blueprint_id) : '';
    const nextYaml = buildDevinBlueprint(previousYaml, plugin.version);
    return {
      orgId, secretExists: secrets.some(s => s.key === SYNC_SECRET),
      bundle: bundles.find(b => b.bundle_id === 'claude-mem'),
      blueprint, previousYaml, nextYaml, plugin,
    };
  }

  async apply(plan: DevinPlan, syncKey: string | undefined, progress: (message: string) => void): Promise<Build> {
    const org = '/v3/organizations/' + encodeURIComponent(plan.orgId);
    const beta = '/v3beta1/organizations/' + encodeURIComponent(plan.orgId);
    if (!plan.secretExists && !syncKey) throw new Error('An organization Cloud Sync key is required.');
    if (plan.secretExists && syncKey) throw new Error('Organization already has a Cloud Sync secret; this command will not replace it.');
    // Recheck existing blueprint before any write. Devin's PATCH has no revision field.
    if (plan.blueprint && await this.yamlFor(org, plan.blueprint.blueprint_id) !== plan.previousYaml) {
      throw new Error('Devin blueprint changed during setup. Rerun connect to use the latest version.');
    }
    if (!plan.secretExists) {
      progress('Validating your Cloud Sync account');
      let response: Response;
      try {
        response = await this.transport('https://cmem.ai/api/pro/validate-setup', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ setup_token: syncKey }), redirect: 'error', signal: AbortSignal.timeout(SMALL_REQUEST_TIMEOUT_MS),
        });
      } catch { throw new Error('Could not validate Cloud Sync account. No credentials were saved.'); }
      if (!response.ok) throw new Error('Cloud Sync key was not accepted (HTTP ' + response.status + '). No credentials were saved.');
      let result: { success?: boolean; config?: { user_id?: string; plan_tier?: string } };
      try { result = await response.json() as typeof result; }
      catch { throw new Error('Cloud Sync account validation returned an invalid response.'); }
      if (!result.success || !result.config?.user_id || !result.config?.plan_tier) throw new Error('Cloud Sync account validation returned incomplete information.');
      progress('Saving the organization Cloud Sync secret');
      await this.json('POST', org + '/secrets', {
        type: 'key-value', key: SYNC_SECRET, value: syncKey, is_sensitive: true,
        note: 'Claude-Mem shared organization memory',
      });
    }
    if (plan.nextYaml !== plan.previousYaml) {
      progress('Configuring the environment');
      if (plan.blueprint) {
        await this.json('PATCH', org + '/snapshot-setup/blueprints/' + encodeURIComponent(plan.blueprint.blueprint_id), { contents: plan.nextYaml });
      } else {
        await this.json('POST', org + '/snapshot-setup/blueprints', { contents: plan.nextYaml });
      }
    }
    // Upload the official plugin last, after its environment and credentials
    // are configured. An existing managed plugin is intentionally replaced
    // with the selected version, guarded by the API's revision token.
    progress('Installing the official Claude-Mem plugin');
    await this.json('PUT', beta + '/plugins/uploads', {
      files: plan.plugin.files,
      ...(plan.bundle ? { revision_token: plan.bundle.revision_token } : {}),
    });
    progress('Building the Devin environment');
    return this.json<Build>('POST', org + '/snapshot-setup/builds', {});
  }

  async buildStatus(orgId: string, buildId: string): Promise<Build> {
    return this.json<Build>('GET', '/v3/organizations/' + encodeURIComponent(orgId) + '/snapshot-setup/builds/' + encodeURIComponent(buildId));
  }

  async checkBuild(buildId: string, requestedOrg?: string): Promise<Build> {
    const orgId = await this.resolveOrganization(requestedOrg);
    return this.buildStatus(orgId, buildId);
  }
}
