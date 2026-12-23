import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import {
  buildDevinBlueprint, DevinProvisioner, readDevinPlugin, SYNC_SECRET,
  type PluginPackage,
} from '../../src/npx-cli/commands/devin-cloud-provision.js';

const plugin: PluginPackage = { version: '17.2.4', files: [{ path: '.devin-plugin/plugin.json', content: '{"name":"claude-mem"}' }] };
const ORG = '/v3/organizations/org-test';
const BETA = '/v3beta1/organizations/org-test';
const blueprint = 'initialize: |\n  echo keep-init\nmaintenance: |\n  echo keep-maintenance\nknowledge:\n  - name: lint\n    contents: npm run lint\n';

function apiFixture(options: { existing?: boolean; invalidKey?: boolean; changedBlueprint?: boolean; org?: string } = {}) {
  const requests: Array<{ path: string; method: string; body: any; auth: string | null }> = [];
  let yamlReads = 0;
  let current = options.existing ? blueprint : '';
  const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ path: url.pathname, method, body, auth: new Headers(init?.headers).get('Authorization') });
    if (url.hostname === 'download.example.com') {
      yamlReads++;
      return new Response(options.changedBlueprint && yamlReads > 1 ? current + '# changed\n' : current);
    }
    if (url.hostname === 'cmem.ai') {
      return options.invalidKey ? response({ error: 'must not be printed' }, 401) : response({ success: true, config: { user_id: 'shared-account', plan_tier: 'pro' } });
    }
    if (url.pathname === '/v3/self') return response({ org_id: options.org ?? 'org-test' });
    if (url.pathname === ORG + '/secrets' && method === 'GET') return response({ items: options.existing ? [{ key: SYNC_SECRET }] : [], has_next_page: false });
    if (url.pathname === BETA + '/managed-plugins/bundles') return response({ items: options.existing ? [{ bundle_id: 'claude-mem', revision_token: 'rev-1' }] : [], has_next_page: false });
    if (url.pathname === ORG + '/snapshot-setup/blueprints' && method === 'GET') return response({ data: options.existing ? [{ blueprint_id: 'bp-1', type: 'org' }] : [] });
    if (url.pathname === ORG + '/snapshot-setup/blueprints/bp-1/contents') return response({ url: 'https://download.example.com/blueprint' });
    if (url.pathname === ORG + '/snapshot-setup/builds' && method === 'POST') return response({ build_id: 'build-1', status: 'pending' });
    if (url.pathname === ORG + '/snapshot-setup/builds/build-1') return response({ build_id: 'build-1', status: 'succeeded' });
    if (method === 'PATCH' && url.pathname === ORG + '/snapshot-setup/blueprints/bp-1') { current = body.contents; return response({ blueprint_id: 'bp-1' }); }
    if (['POST', 'PUT'].includes(method)) return response({});
    throw new Error('Unexpected request: ' + method + ' ' + url.pathname);
  }) as typeof fetch;
  return { requests, provisioner: new DevinProvisioner('cog_fixture', fetcher) };
}

describe('Devin cloud connect', () => {
  test('bundles the actual Devin manifest, hooks, MCP and skills without runtime binaries', () => {
    const root = fileURLToPath(new URL('../../plugin/', import.meta.url));
    const result = readDevinPlugin(root);
    const paths = result.files.map(f => f.path);
    expect(paths).toContain('.devin-plugin/plugin.json');
    expect(paths).toContain('hooks.json');
    expect(paths).toContain('devin.mcp.json');
    expect(paths).toContain('skills/mem-search/SKILL.md');
    expect(paths.some(p => p.startsWith('scripts/'))).toBe(false);
  });

  test('preserves unrelated blueprint scripts and fields and is idempotent', () => {
    const result = buildDevinBlueprint(blueprint, plugin.version);
    const config = parse(result);
    expect(config.initialize).toContain('echo keep-init');
    expect(config.initialize).toContain('claude-mem@17.2.4');
    expect(config.maintenance).toContain('echo keep-maintenance');
    expect(config.maintenance).toContain('plan = config');
    expect(config.knowledge).toEqual([{ name: 'lint', contents: 'npm run lint' }]);
    expect(buildDevinBlueprint(result, plugin.version)).toBe(result);
    const updated = parse(buildDevinBlueprint(result, '17.3.0'));
    expect(updated.initialize).toContain('claude-mem@17.3.0');
    expect(updated.initialize).not.toContain('claude-mem@17.2.4');
  });

  test('upgrades the exact documented manual recipe without discarding other environment commands', () => {
    const docs = readFileSync(new URL('../../docs/public/devin-integration.mdx', import.meta.url), 'utf8');
    const yaml = docs.match(/```yaml\n([\s\S]*?)\n```/)?.[1];
    if (!yaml) throw new Error('Missing manual recipe');
    const migrated = parse(buildDevinBlueprint(yaml, plugin.version));
    expect(migrated.initialize).toContain('claude-mem@17.2.4');
    expect(migrated.initialize).not.toContain('claude-mem@latest');
    expect(migrated.maintenance).toContain('plan = config');
    expect(migrated.maintenance.match(/CLAUDE-MEM DEVIN MANAGED/g)).toHaveLength(2);
  });

  test('does not overwrite malformed or manually configured blueprints', () => {
    expect(() => buildDevinBlueprint('initialize: [a, b]', plugin.version)).toThrow();
    expect(() => buildDevinBlueprint('initialize: npx claude-mem install', plugin.version)).toThrow();
    expect(() => buildDevinBlueprint('initialize: |\n  # BEGIN CLAUDE-MEM DEVIN MANAGED\n', plugin.version)).toThrow();
    expect(() => buildDevinBlueprint('', '17.2.4; echo bad')).toThrow();
  });

  test('plans without making any mutations, then provisions all required resources', async () => {
    const { requests, provisioner } = apiFixture();
    const plan = await provisioner.plan(plugin);
    expect(requests.every(r => r.method === 'GET')).toBe(true);
    expect(plan.secretExists).toBe(false);
    const build = await provisioner.apply(plan, 'cm_pro_fixture', () => {});
    const writes = requests.filter(r => r.method !== 'GET');
    expect(writes.map(r => [r.method, r.path])).toEqual([
      ['POST', '/api/pro/validate-setup'],
      ['POST', ORG + '/secrets'],
      ['POST', ORG + '/snapshot-setup/blueprints'],
      ['PUT', BETA + '/plugins/uploads'],
      ['POST', ORG + '/snapshot-setup/builds'],
    ]);
    expect(writes[1].body).toMatchObject({ type: 'key-value', key: SYNC_SECRET, is_sensitive: true });
    expect(writes[1].body.value).toBe('cm_pro_fixture');
    expect(writes[2].body.contents).not.toContain('cm_pro_fixture');
    expect(writes[3].body.files).toEqual(plugin.files);
    expect(writes[0].auth).toBeNull();
    expect(build.status).toBe('pending');
    expect((await provisioner.buildStatus('org-test', build.build_id)).status).toBe('succeeded');
  });

  test('uses existing organization secret and guarded plugin revision without leaking API key to presigned URL', async () => {
    const { requests, provisioner } = apiFixture({ existing: true });
    const plan = await provisioner.plan(plugin);
    expect(plan.secretExists).toBe(true);
    await provisioner.apply(plan, undefined, () => {});
    expect(requests.filter(r => r.path === '/blueprint').every(r => r.auth === null)).toBe(true);
    expect(requests.some(r => r.method === 'POST' && r.path === ORG + '/secrets')).toBe(false);
    const patch = requests.find(r => r.method === 'PATCH')!;
    expect(parse(patch.body.contents).initialize).toContain('echo keep-init');
    expect(requests.find(r => r.method === 'PUT')!.body.revision_token).toBe('rev-1');
  });

  test('checks an existing snapshot without provisioning resources or crossing organizations', async () => {
    const { requests, provisioner } = apiFixture();
    expect(await provisioner.checkBuild('build-1', 'org-test')).toEqual({ build_id: 'build-1', status: 'succeeded' });
    expect(requests.map(r => [r.method, r.path])).toEqual([
      ['GET', '/v3/self'],
      ['GET', ORG + '/snapshot-setup/builds/build-1'],
    ]);
    await expect(provisioner.checkBuild('build-1', 'org-other')).rejects.toThrow('different organization');
    expect(requests.slice(2).map(r => r.path)).toEqual(['/v3/self']);
  });

  test('invalid account, mismatched org, and concurrent blueprint edit stop before writes', async () => {
    const invalid = apiFixture({ invalidKey: true });
    const plan = await invalid.provisioner.plan(plugin);
    await expect(invalid.provisioner.apply(plan, 'cm_pro_fixture', () => {})).rejects.toThrow('HTTP 401');
    expect(invalid.requests.filter(r => r.method !== 'GET').map(r => r.path)).toEqual(['/api/pro/validate-setup']);
    const mismatched = apiFixture({ org: 'org-other' });
    await expect(mismatched.provisioner.plan(plugin, 'org-test')).rejects.toThrow('different organization');
    expect(mismatched.requests.length).toBe(1);
    const changed = apiFixture({ existing: true, changedBlueprint: true });
    const existing = await changed.provisioner.plan(plugin);
    await expect(changed.provisioner.apply(existing, undefined, () => {})).rejects.toThrow('changed during setup');
    expect(changed.requests.every(r => r.method === 'GET')).toBe(true);
  });
});
