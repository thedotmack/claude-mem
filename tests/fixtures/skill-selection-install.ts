// Run only in an isolated Bun child. No network, runtimes, or real home writes.
import { spyOn } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { strict as assert } from 'assert';
const scratch = mkdtempSync(join(tmpdir(), 'skill-install-'));
try {
  process.env.CODEX_HOME = join(scratch, 'codex');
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
  const { copyPluginToCache, copyPluginToMarketplace } = await import('../../src/npx-cli/commands/install.js');
  const active = (root: string) => join(root, 'skills', 'make-plan', 'SKILL.md');
  const saved = (root: string) => join(root, '.claude-mem-disabled-skills', 'make-plan', 'SKILL.md');
  const marketplace = join(paths.marketplaceDirectory(), 'plugin');
  const scenario = process.argv[2] ?? 'boundaries';
  if (scenario === 'openclaw') {
    // npm pack retains the dedicated wrapper but drops symlinks to shared skills.
    const source = join(pkg, 'openclaw');
    mkdirSync(join(source, 'skills', '2026'), { recursive: true });
    mkdirSync(join(source, 'dist'));
    writeFileSync(join(source, 'dist/index.js'), 'export default {}');
    writeFileSync(join(source, 'openclaw.plugin.json'), JSON.stringify({ skills: ['skills/2026', 'skills/do', 'skills/make-plan'] }));
    writeFileSync(join(source, 'skills', '2026', 'SKILL.md'), 'OpenClaw recap');
    for (const name of ['do', '2026']) {
      mkdirSync(join(plugin, 'skills', name), { recursive: true });
      writeFileSync(join(plugin, 'skills', name, 'SKILL.md'), '# ' + name);
    }
    process.env.OPENCLAW_STATE_DIR = join(scratch, 'state');
    process.env.OPENCLAW_CONFIG_PATH = join(scratch, 'state', 'openclaw.json');
    copyPluginToMarketplace();
    assert(!existsSync(join(source, 'skills', 'do')), 'the npm package stays intact');
    const { installOpenClawPlugin } = await import('../../src/services/integrations/OpenClawInstaller.js');
    assert.equal(installOpenClawPlugin(), 0);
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
    const codex = process.env.CODEX_HOME;
    const alias = join(codex, 'skills', '2026', 'SKILL.md');
    mkdirSync(codex);
    mkdirSync(join(plugin, 'skills', '2026', 'scripts'), { recursive: true });
    writeFileSync(join(plugin, 'skills', '2026', 'SKILL.md'), '# 2026');
    writeFileSync(join(plugin, 'skills', '2026', 'scripts', 'open.cjs'), '');
    copyPluginToMarketplace();
    assert(!existsSync(alias), 'do not enable a shortcut for a non-Codex installation');
    const setCodex = (enabled: boolean) =>
      writeFileSync(join(codex, 'config.toml'), `[plugins."claude-mem@claude-mem-local"]\nenabled = ${enabled}\n`);
    setCodex(true);
    await copyPluginToCache('15.15.2');
    copyPluginToMarketplace();
    assert(existsSync(active(paths.pluginCacheDirectory('15.15.2'))));
    assert(existsSync(active(marketplace)));
    assert(existsSync(alias));
    writeFileSync(settings, JSON.stringify({ CLAUDE_MEM_SKILLS_DISABLED: 'make-plan,2026' }));
    for (const version of ['15.15.2', '15.15.3']) {
      writeFileSync(active(plugin), `updated ${version}`);
      await copyPluginToCache(version);
      copyPluginToMarketplace();
      assert(!existsSync(alias), 'repair must remove the disabled shortcut');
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
    assert(existsSync(alias), 'repair must restore the re-enabled shortcut');
    setCodex(false);
    copyPluginToMarketplace();
    assert(!existsSync(alias), 'repair must remove the shortcut when the Codex plugin is disabled');
    assert(existsSync(join(marketplace, 'skills', '2026', 'SKILL.md')), 'other clients keep the shared skill');
    setCodex(true);
    copyPluginToMarketplace();
    assert(existsSync(alias), 'repair must restore the shortcut when the Codex plugin is enabled again');
    console.log('skill install/update boundaries passed');
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
