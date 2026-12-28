import { describe, expect, it } from 'bun:test';
import { readTomlBooleanInTable, setTomlFeatureEnabled, setTomlPluginEnabled } from '../../src/services/integrations/CodexCliInstaller.js';

const pluginId = 'claude-mem@claude-mem-local';

describe('Codex tables spelled without a header', () => {
  it.each([
    ['features.web = true\nmodel = "x"\n', 'features.hooks = true\nfeatures.web = true\nmodel = "x"\n'],
    ['features.web = true\r\n', 'features.hooks = true\r\nfeatures.web = true\r\n'],
    ['features.list = [\n  "a",\n]\n', 'features.hooks = true\nfeatures.list = [\n  "a",\n]\n'],
    ['features = { web = true } # mine\n', 'features = { hooks = true, web = true } # mine\n'],
    ['features = { web = true, hooks = false }\n', 'features = { web = true, hooks = true }\n'],
    ['features = {}\n', 'features = { hooks = true }\n'],
  ])('enables a feature in %j', (content, expected) => {
    expect((Bun.TOML.parse(expected) as any).features.hooks).toBe(true);
    const enabled = setTomlFeatureEnabled(content, 'hooks', true);
    expect(enabled).toBe(expected);
    expect(setTomlFeatureEnabled(enabled, 'hooks', true)).toBe(enabled);
  });

  it.each([
    `plugins = { "other@x" = { enabled = true } }\n`,
    `plugins = { "${pluginId}" = { enabled = false }, "other@x" = { enabled = true } }\n`,
    `[plugins]\n"${pluginId}" = { enabled = false }\n"other@x".enabled = true\n`,
    `[plugins]\n"${pluginId}".note = "}, {"\n"other@x".enabled = true\n`,
  ])('enables the plugin in %j', (content) => {
    const enabled = setTomlPluginEnabled(content, pluginId, true);
    const { plugins } = Bun.TOML.parse(enabled) as any;
    expect(plugins[pluginId].enabled).toBe(true);
    expect(plugins['other@x']).toEqual({ enabled: true });
    expect(setTomlPluginEnabled(enabled, pluginId, true)).toBe(enabled);
    // Uninstall and the capture hook find the plugin by reading this back.
    const table = `[plugins."${pluginId}"]`;
    expect(readTomlBooleanInTable(enabled, table, 'enabled')).toBe(true);
    expect(readTomlBooleanInTable(setTomlPluginEnabled(enabled, pluginId, false), table, 'enabled')).toBe(false);
  });

  it('does not touch a table of the same name inside another table', () => {
    const content = '[profiles.other]\nfeatures = { web = true }\n';
    expect(setTomlFeatureEnabled(content, 'hooks', true)).toBe(`${content}\n[features]\nhooks = true\n`);
  });
});
