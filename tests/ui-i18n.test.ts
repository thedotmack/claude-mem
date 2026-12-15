import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript-compiler-api';
import { LOCALE_NAMES, parseLocale, interpolate, placeholders } from '../src/ui/i18n/locale.ts';
import { viewerZh } from '../src/ui/i18n/viewer-zh.ts';
import { myworkZh } from '../src/ui/i18n/mywork-zh.ts';
import { setupZh } from '../src/ui/i18n/setup-zh.ts';
import { settingsZh } from '../src/ui/i18n/settings-zh.ts';
import { viewerKo } from '../src/ui/i18n/viewer-ko.ts';
import { myworkKo } from '../src/ui/i18n/mywork-ko.ts';
import { setupKo } from '../src/ui/i18n/setup-ko.ts';
import { settingsKo } from '../src/ui/i18n/settings-ko.ts';
import { myworkTr } from '../src/ui/i18n/mywork-tr.ts';
import { viewerPtBr } from '../src/ui/i18n/viewer-pt-BR.ts';
import { myworkPtBr } from '../src/ui/i18n/mywork-pt-BR.ts';
import { setupPtBr } from '../src/ui/i18n/setup-pt-BR.ts';
import { settingsPtBr } from '../src/ui/i18n/settings-pt-BR.ts';
import { viewerFr } from '../src/ui/i18n/viewer-fr.ts';
import { myworkFr } from '../src/ui/i18n/mywork-fr.ts';
import { setupFr } from '../src/ui/i18n/setup-fr.ts';
import { settingsFr } from '../src/ui/i18n/settings-fr.ts';
import { viewerRu } from '../src/ui/i18n/viewer-ru.ts';
import { myworkRu } from '../src/ui/i18n/mywork-ru.ts';
import { setupRu } from '../src/ui/i18n/setup-ru.ts';
import { settingsRu } from '../src/ui/i18n/settings-ru.ts';
import { viewerJa } from '../src/ui/i18n/viewer-ja.ts';
import { settingsJa } from '../src/ui/i18n/settings-ja.ts';
import { setupJa } from '../src/ui/i18n/setup-ja.ts';
import { myworkJa } from '../src/ui/i18n/mywork-ja.ts';
import { MEMORY_PLACE, MY_WORK_PLACES } from '../src/ui/app-places.ts';
import { FEED_ASSET_AVAILABILITY_LABELS, FEED_ASSET_TYPE_LABELS } from '../src/shared/work-feed.ts';
import { DIMENSIONS, PERSPECTIVE_LABELS } from '../src/ui/my-work/src/live/work-feed-view.ts';
import { CRITERION_LABELS } from '../src/shared/delivery-inspection.ts';
import { REVIEW_STACK_VERDICT_LABELS } from '../src/shared/review-stack.ts';

const UI_ROOT = fileURLToPath(new URL('../src/ui/', import.meta.url));

/** Every literal t('…') call in the .ts and .tsx files under `directory` (tests left out), with the file it is in. */
function literalTranslationKeys(directory: string): { path: string; key: string }[] {
  const found: { path: string; key: string }[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) { found.push(...literalTranslationKeys(path)); continue; }
    if (!/\.tsx?$/.test(path) || path.includes('.test.')) continue;
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 't'
        && node.arguments.length && ts.isStringLiteral(node.arguments[0])) {
        found.push({ path, key: node.arguments[0].text });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return found;
}

/**
 * The words a t() call picks with a ternary (or `??` / `||`) inside it, such as t(failed ? 'A' : 'B'), under
 * `directory`: the check above sees only a string as the first argument, so these keys would go unchecked.
 */
function conditionalTranslationKeys(directory: string): { path: string; key: string }[] {
  const found: { path: string; key: string }[] = [];
  const literalsIn = (node: ts.Node, keys: string[]): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) keys.push(node.text);
    else if (ts.isConditionalExpression(node)) { literalsIn(node.whenTrue, keys); literalsIn(node.whenFalse, keys); }
    else if (ts.isParenthesizedExpression(node)) literalsIn(node.expression, keys);
    else if (ts.isBinaryExpression(node) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
      literalsIn(node.left, keys); literalsIn(node.right, keys);
    }
  };
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) { found.push(...conditionalTranslationKeys(path)); continue; }
    if (!/\.tsx?$/.test(path) || path.includes('.test.')) continue;
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.getText(source) === 't'
        && node.arguments.length && !ts.isStringLiteral(node.arguments[0])) {
        const keys: string[] = [];
        literalsIn(node.arguments[0], keys);
        found.push(...keys.map(key => ({ path, key })));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return found;
}

/** The literal t() calls under these folders of src/ui whose words `catalog` lacks, as "file: words". */
function wordsMissingFrom(catalog: Record<string, string>, folders: string[]): string[] {
  return folders.flatMap(folder => literalTranslationKeys(join(UI_ROOT, folder)))
    .filter(({ key }) => !(key in catalog) && key !== 'GitHub')
    .map(({ path, key }) => `${path}: ${key}`);
}

describe('UI language catalogs', () => {
  it('keeps English as the default and accepts each supported locale', () => {
    assert.equal(parseLocale(null), 'en');
    assert.equal(parseLocale('fr'), 'fr');
    assert.equal(LOCALE_NAMES.fr, 'Français');
    assert.equal(parseLocale('fr-FR'), 'en');
    assert.equal(parseLocale('zh-CN'), 'zh-CN');
    assert.equal(parseLocale('ko'), 'ko');
    assert.equal(parseLocale('tr'), 'tr');
    assert.equal(parseLocale('pt-BR'), 'pt-BR');
    assert.equal(LOCALE_NAMES['pt-BR'], 'Português (Brasil)');
    assert.equal(parseLocale('ru'), 'ru');
    assert.equal(LOCALE_NAMES.ru, 'Русский');
    assert.equal(parseLocale('ja'), 'ja');
    assert.equal(LOCALE_NAMES.ja, '日本語');
    assert.equal(parseLocale('ja-JP'), 'en');
    assert.equal(parseLocale('toString'), 'en');
  });

  it('interpolates values without interpreting them as replacement syntax', () => {
    assert.equal(interpolate('Delete {count} items for {name}?', { count: 2, name: '$&' }), 'Delete 2 items for $&?');
    assert.equal(interpolate('{unknown}', {}), '{unknown}');
  });

  for (const [name, catalog] of Object.entries({
    viewerZh, myworkZh, setupZh, settingsZh,
    viewerKo, myworkKo, setupKo, settingsKo, myworkTr,
    viewerFr, myworkFr, setupFr, settingsFr,
    viewerPtBr, myworkPtBr, setupPtBr, settingsPtBr,
    viewerRu, myworkRu, setupRu, settingsRu,
    viewerJa, myworkJa, setupJa, settingsJa,
  })) {
    it(`${name} has nonempty translations and preserves interpolation placeholders`, () => {
      assert.ok(Object.keys(catalog).length > 0);
      for (const [english, translated] of Object.entries(catalog)) {
        assert.ok(english.trim(), `${name}: empty source`);
        assert.ok(translated.trim(), `${name}: empty translation for ${english}`);
        assert.deepEqual(placeholders(translated), placeholders(english), `${name}: ${english}`);
      }
    });
  }

  // Every literal t() call has a zh entry (below), so matching the zh keys covers the whole UI.
  for (const [name, localized, chinese] of [
    ['viewerKo', viewerKo, viewerZh], ['myworkKo', myworkKo, myworkZh], ['setupKo', setupKo, setupZh], ['settingsKo', settingsKo, settingsZh],
    ['viewerFr', viewerFr, viewerZh], ['myworkFr', myworkFr, myworkZh], ['setupFr', setupFr, setupZh], ['settingsFr', settingsFr, settingsZh],
    ['viewerPtBr', viewerPtBr, viewerZh], ['myworkPtBr', myworkPtBr, myworkZh], ['setupPtBr', setupPtBr, setupZh], ['settingsPtBr', settingsPtBr, settingsZh],
    ['viewerRu', viewerRu, viewerZh], ['myworkRu', myworkRu, myworkZh], ['setupRu', setupRu, setupZh], ['settingsRu', settingsRu, settingsZh],
    ['viewerJa', viewerJa, viewerZh], ['myworkJa', myworkJa, myworkZh], ['setupJa', setupJa, setupZh], ['settingsJa', settingsJa, settingsZh],
  ] as const) {
    it(`${name} translates exactly the strings its Chinese catalog does`, () => {
      assert.deepEqual(Object.keys(localized).sort(), Object.keys(chinese).sort());
    });
  }

  it('the Turkish My Work catalog covers the same strings as the Chinese catalog, plus the viewer words it alone serves', () => {
    // Turkish has only My Work's catalog (src/ui/i18n/core.ts), which the viewer reads too: it keeps the viewer's words My
    // Work no longer uses (design pass Phase 8 removed My Work's last "Open"; SessionCardMenu still shows it).
    const viewerOnly = ['Open'];
    for (const words of viewerOnly) assert.ok(words in viewerZh && !(words in myworkZh), words);
    assert.deepEqual(Object.keys(myworkTr).filter((words) => !viewerOnly.includes(words)).sort(), Object.keys(myworkZh).sort());
  });

  it('every literal t() call has a catalog entry', () => {
    assert.deepEqual(wordsMissingFrom({ ...viewerZh, ...myworkZh, ...setupZh, ...settingsZh }, ['viewer', 'my-work/src']), []);
  });

  // The bar shows each place's words through t() from one list (src/ui/app-places.ts), which this check's literal
  // search cannot see: every My Work catalog, Turkish included, has them.
  it('every place in the bar has its words in every My Work catalog', () => {
    const words = [...MY_WORK_PLACES.flatMap(place => [place.label, place.shortLabel]), MEMORY_PLACE.label];
    for (const [name, catalog] of Object.entries({ myworkZh, myworkKo, myworkFr, myworkPtBr, myworkRu, myworkTr, myworkJa })) {
      assert.deepEqual(words.filter(word => !(word in catalog)), [], name);
    }
  });

  it('translates Feed perspectives, filter prompts and Library asset labels in every My Work catalog', () => {
    const words = [
      ...Object.values(PERSPECTIVE_LABELS),
      ...Object.values(DIMENSIONS).flatMap(({ label, choose, any }) => [label, choose, any]),
      ...Object.values(FEED_ASSET_TYPE_LABELS), ...Object.values(FEED_ASSET_AVAILABILITY_LABELS),
    ];
    for (const [name, catalog] of Object.entries({ myworkZh, myworkKo, myworkFr, myworkPtBr, myworkRu, myworkTr, myworkJa })) {
      assert.deepEqual(words.filter(word => !(word in catalog)), [], name);
    }
  });

  it('translates requirement checks and review verdicts in every My Work catalog', () => {
    const labels = [...Object.values(CRITERION_LABELS), ...Object.values(REVIEW_STACK_VERDICT_LABELS)];
    for (const [name, catalog] of Object.entries({ myworkZh, myworkKo, myworkFr, myworkPtBr, myworkRu, myworkTr, myworkJa })) {
      assert.deepEqual(labels.filter(label => !(label in catalog)), [], name);
    }
  });

  // Setup's own screens and the memory viewer: My Work's pages still have such calls without entries (their track's to fix).
  it('every word a setup or viewer t() call picks with a ternary has a catalog entry', () => {
    const catalog = { ...viewerZh, ...myworkZh, ...setupZh, ...settingsZh };
    assert.deepEqual(['my-work/src/setup', 'viewer'].flatMap(folder => conditionalTranslationKeys(join(UI_ROOT, folder)))
      .filter(({ key }) => !(key in catalog)).map(({ path, key }) => `${path}: ${key}`), []);
  });

  // Turkish reads the My Work catalog alone (core.ts), so words that only the setup or viewer catalogs carry, such as
  // 'Try again', show in English to a Turkish reader while the check above passes. My Work's setup flow has no Turkish
  // catalog, so only its pages and components are checked here.
  it('the Turkish catalog has the words of every literal t() call in My Work’s pages and components', () => {
    assert.deepEqual(wordsMissingFrom(myworkTr, ['my-work/src/pages', 'my-work/src/components']), []);
  });

  for (const catalogs of [
    [viewerZh, myworkZh, setupZh, settingsZh],
    [viewerKo, myworkKo, setupKo, settingsKo],
    [viewerFr, myworkFr, setupFr, settingsFr],
    [viewerPtBr, myworkPtBr, setupPtBr, settingsPtBr],
    [viewerRu, myworkRu, setupRu, settingsRu],
    [viewerJa, myworkJa, setupJa, settingsJa],
  ]) {
    it('shared English phrases have the same translation across catalogs', () => {
      const seen = new Map<string, string>();
      for (const catalog of catalogs) {
        for (const [key, value] of Object.entries(catalog)) {
          if (seen.has(key)) assert.equal(value, seen.get(key), key);
          seen.set(key, value);
        }
      }
    });
  }
});

describe('settings schema and message placeholders', () => {
  it('translates whole settings messages and every schema word in each locale', async () => {
    const { SETTINGS_SCHEMA } = await import('../src/shared/settings-schema');
    const { PRESET_WORDS, SECTION_SUBGROUPS, SECTION_WORDS } = await import('../src/ui/viewer/components/ContextSettingsModal');
    const { SETTING_ISSUE_WORDS } = await import('../src/ui/viewer/components/SettingsField');
    const { MEANING_SEARCH_STATE_WORDS } = await import('../src/ui/meaning-search-state');
    const keys = new Set(Object.values(SETTINGS_SCHEMA).flatMap(field => [
      field.label, field.help, ...(field.kind === 'select' ? field.options.map(option => option.label) : []),
    ]));
    const guidance = 'Set {key} in {settingsFile} or the worker environment.';
    keys.add(guidance);
    for (const { title, help } of [...Object.values(SECTION_WORDS), ...Object.values(PRESET_WORDS)]) { keys.add(title); keys.add(help); }
    for (const { navTitle } of Object.values(SECTION_WORDS)) if (navTitle) keys.add(navTitle);
    for (const groups of Object.values(SECTION_SUBGROUPS)) if (groups) for (const { title } of groups) keys.add(title);
    for (const word of [...Object.values(SETTING_ISSUE_WORDS), ...Object.values(MEANING_SEARCH_STATE_WORDS)]) keys.add(word);
    keys.add('Search status could not be loaded');
    keys.add('{indexed} of {total} records indexed');
    keys.add('Set {key} in {settingsFile} or {envKey} in {envFile}.');
    keys.add('Run {command} to restore a snapshot.');
    keys.add('Loading settings…');
    keys.add('Preview preset');
    keys.add('Unavailable with the hosted claude-mem observer.');
    keys.add('Open the viewer on the worker machine to change worker settings.');
    keys.add('Could not refresh settings details. Showing the last loaded details.');
    keys.add('Images kept');
    keys.add('Images not kept');
    const placeholders = (word: string) => [...word.matchAll(/\{\w+\}/g)].map(match => match[0]).sort();
    for (const [viewer, settings] of [
      [viewerZh, settingsZh], [viewerKo, settingsKo], [viewerFr, settingsFr],
      [viewerPtBr, settingsPtBr], [viewerRu, settingsRu], [viewerJa, settingsJa],
    ]) {
      const catalog: Record<string, string> = { ...viewer, ...settings };
      assert.deepEqual([...keys].filter(key => !catalog[key]), []);
      for (const key of keys) assert.deepEqual(placeholders(catalog[key]), placeholders(key), key);
      assert.notEqual(catalog['What the next session receives'], catalog['Loading settings…']);
    }
    assert.ok(settingsJa[guidance].indexOf('{settingsFile}') < settingsJa[guidance].indexOf('{key}'));
    assert.equal(Object.hasOwn(myworkTr, guidance), false);
    assert.equal(Object.hasOwn(myworkTr, 'What the next session receives'), false);
  });
});
