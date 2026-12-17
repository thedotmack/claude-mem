import { describe, expect, it } from 'bun:test';
import { viewerJa } from '../../src/ui/i18n/viewer-ja';
import { settingsJa } from '../../src/ui/i18n/settings-ja';
import { setupJa } from '../../src/ui/i18n/setup-ja';
import { myworkJa } from '../../src/ui/i18n/mywork-ja';

const glossary = {
  Settings: '設定',
  Save: '保存',
  Cancel: 'キャンセル',
  Memory: '記憶',
  Requests: '依頼',
  'Review Stack': '確認待ち',
  'My Rules': 'マイルール',
  'Focus areas': '注力分野',
};

describe('Japanese UI glossary', () => {
  it('names the loading settings category and the context preview', () => {
    expect(settingsJa.Loading).toBe('読み込み');
    expect(settingsJa['Saved context preview']).toContain('引き継ぐ内容');
  });

  it('keeps the Cloud Sync handoff note title verbatim in My Work', () => {
    const title = 'Cloud Sync handoff';
    const entries = Object.entries(myworkJa).filter(([english]) => english.includes(title));
    expect(entries.length).toBeGreaterThan(0);
    for (const [english, japanese] of entries) {
      expect(japanese, english).toContain(title);
    }
  });

  for (const [name, catalog] of Object.entries({ viewerJa, settingsJa, setupJa, myworkJa })) {
    it(`${name} uses the glossary for UI labels`, () => {
      for (const [english, japanese] of Object.entries(glossary)) {
        if (english in catalog) expect(catalog[english], english).toBe(japanese);
      }
    });

    it(`${name} avoids 注入 and reserves メモリ for RAM`, () => {
      for (const [english, japanese] of Object.entries(catalog)) {
        expect(japanese, english).not.toContain('注入');
        if (!/\b(RAM|heap|RSS|memory usage)\b/i.test(english)) {
          expect(japanese, english).not.toContain('メモリ');
        }
      }
    });
  }
});
