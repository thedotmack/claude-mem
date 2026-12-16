// Run only in an isolated Bun child. No network, runtimes, or real home writes.
import { spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { strict as assert } from 'assert';
const scratch = mkdtempSync(join(tmpdir(), 'skill-install-'));
try {
  process.env.CODEX_HOME = join(scratch, 'codex');
  process.env.OPENCLAW_STATE_DIR = join(scratch, 'state');
  process.env.OPENCLAW_CONFIG_PATH = join(scratch, 'state', 'openclaw.json');
  process.env.CLAUDE_CONFIG_DIR = join(scratch, 'config');
  process.env.CLAUDE_MEM_DATA_DIR = join(scratch, 'data');
  delete process.env.CLAUDE_MEM_SKILLS_DISABLED;
  mkdirSync(process.env.CLAUDE_MEM_DATA_DIR);
  const settings = join(process.env.CLAUDE_MEM_DATA_DIR, 'settings.json');
  const pkg = join(scratch, 'package');
  const plugin = join(pkg, 'plugin');
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plugin, '.claude-plugin', 'plugin.json'), '{"name":"claude-mem","version":"15.15.2"}');
  writeFileSync(join(plugin, 'package.json'), '{"version":"15.15.2"}');
  writeFileSync(join(pkg, 'package.json'), '{"version":"15.15.2"}');
  for (const name of ['LICENSE', 'NOTICE']) writeFileSync(join(pkg, name), name);
  for (const name of ['make-plan', 'mem-search']) {
    mkdirSync(join(plugin, 'skills', name), { recursive: true });
    writeFileSync(join(plugin, 'skills', name, 'SKILL.md'), `# ${name}`);
  }
  const paths = await import('../../src/npx-cli/utils/paths.js');
  spyOn(paths, 'npmPackageRootDirectory').mockReturnValue(pkg);
  spyOn(paths, 'npmPackagePluginDirectory').mockReturnValue(plugin);
  const { copyPluginToCache, copyPluginToMarketplace, setupIDEs } = await import('../../src/npx-cli/commands/install.js');
  const { createInstallSummary } = await import('../../src/npx-cli/install/error-reporter.js');
  const update = (selected = ['claude-code'], summary = createInstallSummary()) => setupIDEs(selected, summary, undefined, true);
  const active = (root: string) => join(root, 'skills', 'make-plan', 'SKILL.md');
  const saved = (root: string) => join(root, '.claude-mem-disabled-skills', 'make-plan', 'SKILL.md');
  const marketplace = join(paths.marketplaceDirectory(), 'plugin');
  const scenario = process.argv[2] ?? 'boundaries';
  if (scenario === 'codex-update') {
    const codex = await import('../../src/services/integrations/CodexCliInstaller.js');
    const home = process.env.CODEX_HOME;
    const config = join(home, 'config.toml');
    const hooks = join(home, 'hooks.json');
    const id = 'claude-mem@claude-mem-local';
    const root = paths.marketplaceDirectory();
    const calls: string[][] = [];
    let fail = false;
    let listing = JSON.stringify({ installed: [{ pluginId: id, installed: true }] });
    const refresh = codex.refreshInstalledCodexPlugin;
    spyOn(codex, 'refreshInstalledCodexPlugin').mockImplementation(dir => refresh(dir, args => {
      calls.push(args);
      return { status: fail ? 1 : 0, stdout: args[1] === 'list' ? listing : '', stderr: 'PRIVATE-CONFIG', signal: null, pid: 1, output: [] };
    }));
    spyOn(codex, 'installCodexCli').mockImplementation(async () => { throw new Error('Unexpected full install'); });
    mkdirSync(home);
    const staged = join(root, 'plugin/.codex-plugin');
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, 'plugin.json'), '{"name":"claude-mem","version":"15.15.2"}');
    writeFileSync(hooks, '{"other":true}');
    const source = '[marketplaces.claude-mem-local]\nsource_type = "local"\nsource = ' + JSON.stringify(root) + '\n';
    const enabled = '[plugins."' + id + '"]\nenabled = true\n[features]\nhooks = false\n[hooks.state."other"]\ntrusted_hash = "keep"\n';
    const saved = ['claude-code', 'codex-cli'];
    await update(saved);
    assert(!existsSync(config));
    writeFileSync(config, source + enabled);
    await update(saved);
    assert.equal(calls.length, 0, 'no installed plugin cache');
    const cache = join(home, 'plugins/cache/claude-mem-local/claude-mem/15.15.1/.codex-plugin');
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, 'plugin.json'), '{"name":"claude-mem","version":"15.15.1"}');
    for (const text of [source, enabled, source + enabled.replace('true', 'false'),
      source.replace('claude-mem-local', '"claude-mem- local"') + enabled,
      source.replace('"local"', '"git"') + enabled, source.replace(JSON.stringify(root), JSON.stringify(home)) + enabled]) {
      writeFileSync(config, text);
      await update(saved);
      assert.equal(readFileSync(config, 'utf8'), text);
    }
    assert.equal(calls.length, 0);
    writeFileSync(config, source + enabled);
    assert((await update()).includes('codex-cli'));
    await update(saved);
    const commands = [['plugin', 'add', id], ['plugin', 'list', '--marketplace', 'claude-mem-local', '--json']];
    assert.deepEqual(calls, [...commands, ...commands]);
    assert.equal(readFileSync(config, 'utf8'), source + enabled);
    assert.equal(readFileSync(hooks, 'utf8'), '{"other":true}');
    const listed = (enabled: boolean, version?: string) => JSON.stringify({ installed: [{ pluginId: id, installed: true, enabled, version }] });
    for (listing of [listed(true, '15.15.1'), listed(false, '15.15.2'), '{"installed":[]}']) {
      const summary = createInstallSummary();
      await update(saved, summary);
      assert.deepEqual(summary.failedIDEs, ['codex-cli'], listing);
      assert.match(summary.warnings[0].remediation, /codex-cli/);
    }
    for (listing of ['unknown', listed(true), listed(true, '15.15.2')]) {
      const summary = createInstallSummary();
      assert((await update(saved, summary)).includes('codex-cli'));
      assert.deepEqual(summary.failedIDEs, [], listing);
    }
    const literal = "[marketplaces.claude-mem-local]\nsource_type = 'local'\nsource = 'C:\\Users\\test #1'\n";
    assert.deepEqual(codex.readRegisteredMarketplace(literal, 'claude-mem-local'), { source: 'C:\\Users\\test #1', sourceType: 'local' });
    const skill = join(cache, '../skills/2026/SKILL.md');
    const hidden = '\n[[skills.config]] # preserve\npath = ' + JSON.stringify(skill) + '\nenabled = false\n';
    const warnings: string[] = [];
    spyOn(console, 'warn').mockImplementation(message => { warnings.push(String(message)); });
    const before = calls.length;
    const inline = '\n[skills]\nconfig = [{ enabled = false, path = ' + JSON.stringify(skill) + ' }]\n';
    const rootInline = 'skills = { config = [{ enabled = false, path = ' + JSON.stringify(skill) + ' }] }\n';
    for (const choice of [hidden, inline, rootInline]) {
      writeFileSync(config, choice + source + enabled);
      await update(saved);
      assert.equal(calls.length, before, 'updating the versioned skill path would undo its opt-out');
      assert.equal(readFileSync(config, 'utf8'), choice + source + enabled);
    }
    assert.match(warnings.join(' '), /disabled.*skill/i);
    const unrelated = hidden.replace('claude-mem-local', 'other') + hidden.replace('false', 'true');
    const mixed = inline.replace('false', 'true').replace('[{', '[{path = "other", enabled = false}, {');
    for (const choice of [unrelated, mixed]) {
      writeFileSync(config, source + enabled + choice);
      await update(saved);
    }
    assert.deepEqual(calls.slice(before), [...commands, ...commands], 'other plugins and enabled skills must not block refresh');
    fail = true;
    const failedAdd = createInstallSummary();
    await update(saved, failedAdd);
    assert.deepEqual(failedAdd.failedIDEs, ['codex-cli']);
    assert(!JSON.stringify(failedAdd).includes('PRIVATE-CONFIG'));
    console.log('Codex update passed');
  } else if (scenario === 'openclaw' || scenario === 'openclaw-update') {
    // npm pack retains the dedicated wrapper but drops symlinks to shared skills.
    const source = join(pkg, 'openclaw');
    mkdirSync(join(source, 'skills', '2026'), { recursive: true });
    mkdirSync(join(source, 'dist'));
    writeFileSync(join(source, 'dist/index.js'), 'export default {}');
    writeFileSync(join(source, 'openclaw.plugin.json'), JSON.stringify({ id: 'claude-mem', skills: ['skills/2026', 'skills/do', 'skills/make-plan'] }));
    writeFileSync(join(source, 'skills', '2026', 'SKILL.md'), 'OpenClaw recap');
    for (const name of ['do', '2026']) {
      mkdirSync(join(plugin, 'skills', name), { recursive: true });
      writeFileSync(join(plugin, 'skills', name, 'SKILL.md'), '# ' + name);
    }
    copyPluginToMarketplace();
    assert(!existsSync(join(source, 'skills', 'do')), 'the npm package stays intact');
    const { installOpenClawPlugin } = await import('../../src/services/integrations/OpenClawInstaller.js');
    assert.equal(installOpenClawPlugin(), 0);
    if (scenario === 'openclaw-update') {
      const ext = join(scratch, 'state', 'extensions', 'claude-mem');
      const config = process.env.OPENCLAW_CONFIG_PATH;
      const retained = '{plugins:{entries:{"claude-mem":{enabled:true,config:{project:"mine"}}},slots:{memory:"claude-mem"}}} // keep';
      const saved = ['claude-code', 'openclaw'];
      const recap = join(ext, 'skills/2026/SKILL.md');
      const manifest = join(ext, 'openclaw.plugin.json');
      const oldManifest = readFileSync(manifest);
      rmSync(join(ext, 'skills'), { recursive: true });
      writeFileSync(join(ext, 'keep'), 'user');
      for (const disabled of [
        retained.replace('true', 'false'), retained.replace('memory:"claude-mem"', 'memory:"other"'),
        retained.replace('entries:', 'enabled:false,entries:'), retained.replace('entries:', 'deny:["claude-mem"],entries:'),
        retained.replace('entries:', 'allow:["other"],entries:'),
      ]) {
        writeFileSync(config, disabled);
        await update(saved);
        assert(!existsSync(recap));
        assert.equal(readFileSync(config, 'utf8'), disabled);
      }
      writeFileSync(config, retained);
      writeFileSync(manifest, '{"id":"other"}');
      await update(saved);
      assert(!existsSync(recap));
      // The shell installer owns the whole extension. Advancing just its
      // manifest would make --upgrade leave its older nested worker in place.
      const pkgPath = join(ext, 'package.json');
      const wrapper = readFileSync(pkgPath);
      const previous = '{"id":"claude-mem","version":"15.15.1"}';
      const worker = join(ext, 'plugin/scripts/worker-service.cjs');
      writeFileSync(manifest, previous);
      writeFileSync(pkgPath, JSON.stringify({ ...JSON.parse(wrapper.toString()), version: '15.15.1' }));
      await update(saved);
      assert.equal(readFileSync(manifest, 'utf8'), previous);
      mkdirSync(join(ext, 'plugin/scripts'), { recursive: true });
      writeFileSync(worker, 'old worker');
      const warnings: string[] = [];
      spyOn(console, 'warn').mockImplementation(message => { warnings.push(String(message)); });
      await update();
      assert.match(warnings.join(' '), /OpenClaw.*--upgrade/);
      writeFileSync(pkgPath, wrapper);
      await update(saved);
      assert.equal(readFileSync(manifest, 'utf8'), previous);
      assert.equal(readFileSync(worker, 'utf8'), 'old worker');
      assert(!existsSync(recap));
      rmSync(join(ext, 'plugin'), { recursive: true });
      writeFileSync(manifest, oldManifest);
      if (process.platform !== 'win32') {
        const summary = createInstallSummary();
        symlinkSync(scratch, join(ext, 'skills'));
        await update(saved, summary);
        assert.deepEqual(summary.failedIDEs, ['openclaw']);
        assert.match(summary.warnings[0].remediation, /openclaw/);
        assert(!existsSync(join(scratch, '2026')));
        rmSync(join(ext, 'skills'));
      }
      assert((await update()).includes('openclaw'));
      assert.equal(readFileSync(join(ext, 'keep'), 'utf8'), 'user');
      assert.equal(readFileSync(config, 'utf8'), retained);
      console.log('OpenClaw update passed');
    }
    rmSync(pkg, { recursive: true });
    rmSync(join(scratch, 'config'), { recursive: true });
    const skills = join(scratch, 'state', 'extensions', 'claude-mem', 'skills');
    for (const name of ['do', 'make-plan', '2026']) {
      assert.equal(readFileSync(join(skills, name, 'SKILL.md'), 'utf8'), name === '2026' ? 'OpenClaw recap' : '# ' + name);
    }
    console.log('OpenClaw npm skills passed');
  } else if (scenario !== 'boundaries') {
    // Install must finish even when the saved selection cannot be applied in full.
    const warnings: string[] = [];
    spyOn(console, 'warn').mockImplementation((message: string) => { warnings.push(String(message)); });
    const value = scenario === 'invalid-setting' ? 'claude-mem:make-plan' : 'mem-search,make-plan';
    writeFileSync(settings, JSON.stringify({ CLAUDE_MEM_SKILLS_DISABLED: value }));
    await copyPluginToCache('15.15.2');
    copyPluginToMarketplace();
    for (const installed of [paths.pluginCacheDirectory('15.15.2'), marketplace]) {
      assert(existsSync(join(installed, 'skills', 'mem-search', 'SKILL.md')), 'mem-search must stay at its runtime path');
      assert(existsSync(join(installed, '.claude-plugin', 'plugin.json')));
      assert.equal(existsSync(active(installed)), scenario === 'invalid-setting');
    }
    const expected = scenario === 'invalid-setting'
      ? 'could not apply bundled skill selection: CLAUDE_MEM_SKILLS_DISABLED contains an invalid skill name'
      : 'Skill mem-search stays enabled: claude-mem reads it at runtime';
    assert.equal(warnings.filter(warning => warning.includes(expected)).length, 2, `warnings: ${JSON.stringify(warnings)}`);
    console.log(`skill install scenario ${scenario} passed`);
  } else {
    await copyPluginToCache('15.15.2');
    copyPluginToMarketplace();
    assert(existsSync(active(paths.pluginCacheDirectory('15.15.2'))));
    assert(existsSync(active(marketplace)));
    writeFileSync(settings, JSON.stringify({ CLAUDE_MEM_SKILLS_DISABLED: 'make-plan' }));
    for (const version of ['15.15.2', '15.15.3']) {
      writeFileSync(active(plugin), `updated ${version}`);
      await copyPluginToCache(version);
      copyPluginToMarketplace();
      for (const installed of [paths.pluginCacheDirectory(version), marketplace]) {
        assert(!existsSync(active(installed)));
        assert.equal(readFileSync(saved(installed), 'utf-8'), `updated ${version}`);
        assert(existsSync(join(installed, 'skills', 'mem-search', 'SKILL.md')));
      }
      assert(existsSync(active(plugin)), 'published package must stay intact');
    }
    writeFileSync(settings, '{"CLAUDE_MEM_SKILLS_DISABLED":""}');
    await copyPluginToCache('15.15.3');
    copyPluginToMarketplace();
    assert(existsSync(active(paths.pluginCacheDirectory('15.15.3'))));
    assert(existsSync(active(marketplace)));
    console.log('skill install/update boundaries passed');
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
