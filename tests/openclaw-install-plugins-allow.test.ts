// OpenClaw treats a non-empty plugins.allow as exclusive: only the listed plugins load. An absent or
// empty list restricts nothing, so install.sh may join a list the user keeps but must never start one.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uninstallOpenClawPlugin } from '../src/services/integrations/OpenClawInstaller.js';

const installer = readFileSync(join(import.meta.dir, '..', 'openclaw/install.sh'), 'utf8');
const main = installer.lastIndexOf('\nmain "$@"');
if (main < 0) throw new Error('Cannot isolate the OpenClaw installer functions');

type Config = { plugins?: { allow?: string[]; slots?: Record<string, string> } };

describe.skipIf(process.platform === 'win32')('OpenClaw shell installer and plugins.allow', () => {
  let home: string, checkout: string, configFile: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'cmem OpenClaw allow '));
    checkout = join(home, 'checkout');
    configFile = join(home, '.openclaw/openclaw.json');
    mkdirSync(join(checkout, 'openclaw/dist'), { recursive: true });
    mkdirSync(join(home, '.openclaw'));
    writeFileSync(join(checkout, 'openclaw/dist/index.js'), 'export default {}');
    writeFileSync(join(checkout, 'openclaw/openclaw.plugin.json'), JSON.stringify({ id: 'claude-mem' }));
  });

  afterEach(() => rmSync(home, { recursive: true, force: true }));

  // Runs the real install_plugin. The stand-in host leaves plugins.allow alone, as OpenClaw 2026.2.9
  // does, and writes MATERIALIZED on `status` for a host that has no config file until then.
  function install(materialized?: Config) {
    const script = [
      installer.slice(0, main),
      'git() { cp -R "$CHECKOUT" "${!#}"; }',
      'npm() { :; }',
      'npx() { :; }',
      'run_openclaw() { if [[ "$1" == status && -n "$MATERIALIZED" ]]; then printf %s "$MATERIALIZED" > "$HOME/.openclaw/openclaw.json"; fi; }',
      'install_plugin',
    ].join('\n');
    const result = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, HOME: home, TMPDIR: home, CHECKOUT: checkout,
        MATERIALIZED: materialized ? JSON.stringify(materialized) : '',
      },
    });
    expect(result.status).toBe(0);
    return { output: result.stdout, config: JSON.parse(readFileSync(configFile, 'utf8')) as Config };
  }

  const writes = [
    ['an existing config', (config: Config) => { writeFileSync(configFile, JSON.stringify(config)); return install(); }],
    ['a config the host writes after the install', (config: Config) => install(config)],
  ] as const;

  describe.each(writes)('with %s', (_, installOver) => {
    it.each([
      ['no plugins section', {}],
      ['no allow list', { plugins: {} }],
      ['an empty allow list', { plugins: { allow: [] } }],
    ] as [string, Config][])('leaves the host unrestricted given %s', (_, before) => {
      const { output, config } = installOver(before);
      expect(config.plugins?.allow).toEqual(before.plugins?.allow);
      expect(output).not.toContain('plugins.allow');
    });

    it('adds claude-mem to the list the user keeps', () => {
      expect(installOver({ plugins: { allow: ['my-tools'] } }).config.plugins?.allow).toEqual(['my-tools', 'claude-mem']);
    });
  });

  it('does not list claude-mem twice in a config the host already added it to', () => {
    const { config } = install({ plugins: { allow: ['claude-mem', 'my-tools'] } });
    expect(config.plugins?.allow).toEqual(['claude-mem', 'my-tools']);
  });

  // The stale-entry cleanup takes claude-mem out before the host runs. A list that restricted the
  // host before the reinstall still does, even one that named nothing else.
  it.each([
    [['claude-mem'], ['claude-mem']],
    [['claude-mem', 'my-tools'], ['my-tools', 'claude-mem']],
  ])('reinstalls over an allow list of %j as %j', (before, after) => {
    writeFileSync(configFile, JSON.stringify({ plugins: { allow: before, slots: { memory: 'claude-mem' } } }));
    expect(install().config.plugins?.allow).toEqual(after);
  });

  // An id left behind by `npx claude-mem uninstall` keeps the list exclusive for a plugin that is gone.
  describe('after npx uninstall', () => {
    const selectors = ['OPENCLAW_HOME', 'OPENCLAW_STATE_DIR', 'OPENCLAW_CONFIG_PATH', 'OPENCLAW_PROFILE'];
    let saved: Array<string | undefined>;
    let log: ReturnType<typeof spyOn>;
    beforeEach(() => {
      saved = selectors.map(key => process.env[key]);
      for (const key of selectors) delete process.env[key];
      process.env.OPENCLAW_HOME = home;
      log = spyOn(console, 'log').mockImplementation(() => {});
    });
    afterEach(() => {
      log.mockRestore();
      selectors.forEach((key, index) => {
        if (saved[index] === undefined) delete process.env[key];
        else process.env[key] = saved[index];
      });
    });

    function uninstall(): Config {
      expect(uninstallOpenClawPlugin()).toBe(0);
      return JSON.parse(readFileSync(configFile, 'utf8'));
    }

    it('gives the user back the list they had before install.sh', () => {
      writeFileSync(configFile, JSON.stringify({ plugins: { allow: ['my-tools'] } }));
      expect(install().config.plugins?.allow).toEqual(['my-tools', 'claude-mem']);
      expect(uninstall().plugins?.allow).toEqual(['my-tools']);
    });

    // The host also writes an entry and the memory slot. Older install.sh versions created
    // ["claude-mem"] for users who had no list.
    it.each([
      [['claude-mem', 'my-tools'], ['my-tools']],
      [['claude-mem'], []],
    ])('turns an installed allow list of %j into %j', (before, after) => {
      writeFileSync(configFile, JSON.stringify({
        plugins: { allow: before, slots: { memory: 'claude-mem' }, entries: { 'claude-mem': { enabled: true } } },
      }));
      expect(uninstall().plugins).toEqual({ allow: after, slots: {}, entries: {} });
    });

    it('leaves a file whose list never named claude-mem as it was, comments included', () => {
      const content = '{ // only these\n plugins: { allow: ["my-tools"], }, }';
      writeFileSync(configFile, content);
      expect(uninstallOpenClawPlugin()).toBe(0);
      expect(readFileSync(configFile, 'utf8')).toBe(content);
    });
  });
});
