# UI languages

The classic memory viewer (`/viewer`), My Work and first-run setup support
English, Simplified Chinese, Korean, French, Brazilian Portuguese, Russian and
Japanese.
Use the **Language**
menu in the viewer header, My Work header, or setup header to select **简体中文**,
**한국어**, **Français**, **Português (Brasil)**, **Русский**, or **日本語**.
My Work also supports **Türkçe**. The Settings page uses English as the fallback for Turkish.

English remains the default. The choice is saved in browser local storage and
shared between pages on the same origin; it does not change
worker configuration or send a language setting to any provider. If browser
storage is unavailable, the choice lasts for the current page.

## What is translated

Application navigation, headings, controls, state labels, prompts, confirmation
dialogs, accessibility labels, settings descriptions and known UI error envelopes.
Recorded requests, memory titles, narratives, quotes, file paths, model identifiers,
commands, product names and opaque server error details remain verbatim.
The display language does not change the language of generated memories. Configure
`CLAUDE_MEM_MODE=code--zh` or `code--ko` separately when Chinese or Korean observations are wanted.

## Development

- `src/ui/i18n/index.ts`: shared React subscription and translation lookup.
- `src/ui/i18n/locale.ts`: locale normalization and safe placeholder interpolation.
- `src/ui/i18n/*-zh.ts`, `*-ko.ts`, `*-fr.ts`, `*-pt-BR.ts`, `*-ru.ts`, `*-ja.ts`, `mywork-tr.ts`: catalogs using the exact English source text as keys.
- `interpolate(t('Moved {title} to {area}'), { title, area })` substitutes once,
  preserving dollar signs and placeholder-like text inside user values.
- Components subscribe with `useI18n()` so an already-open page updates on selection.
- Keep unknown/user-authored values out of translation lookup.

Run `npm run typecheck` at the repository root, then `npm run build` and `npm test`
in `src/ui/my-work`. Additional checks run with:

```sh
node --test tests/ui-i18n.test.ts tests/ui-mywork-interpolation.test.ts
# Viewer tests import TSX; use Bun as in the existing viewer test suite:
bun test tests/viewer/i18n-errors.test.ts
```

## Settings messages

Use one English key for the whole message in each supported settings catalog.
For example, in JSX, pass `Set {key} in {settingsFile} or the worker environment.`
to `SettingsMessage` with the key and path as React code nodes. Translators can
move either named placeholder to fit the sentence. Preserve the names and
repeat each placeholder the same number of times. Field labels, help and
option wording come from `src/shared/settings-schema.ts`.

Update `tests/ui-i18n.test.ts` when you add a message with placeholders. Run
`bun test ./tests/ui-i18n.test.ts` to check the six settings catalogs, including
dynamic schema text and placeholder parity.

## Adding a language

1. Add the locale code and its native name to `LOCALE_NAMES` in `src/ui/i18n/locale.ts`.
   The language menus list it from there.
2. Add one catalog per area (`viewer`, `mywork`, `setup`, `settings`) with the same keys as
   the `-zh` catalogs, and register them in `catalogs` in `src/ui/i18n/core.ts`.
3. Add the language's Today, Yesterday, am and pm words to `WORDS` in
   `src/ui/my-work/src/lib/display-time.ts`.
4. Add the catalogs to `tests/ui-i18n.test.ts`.

The tests verify catalog content, matching placeholders, shared wording, coverage
of literal `t()` calls, safe user-text interpolation and language-independent
stored error messages. They do not claim every possible server-produced message
is translated.

Translate Japanese from the English keys and preserve every placeholder. Use
です・ます for sentences and short labels such as 保存, キャンセル, and 閉じる.
Use 記憶 for product memory and reserve メモリ for RAM. Use 記録 for observation,
要約 for session summary, プロンプト
for prompt, セッション for session, and プロジェクト for project. Use 引き継ぐ内容
for context passed to the next session, 渡す for inject, 記録係の AI for observer,
and AI の提供元 for provider. Use 意味で探す and 語で探す for meaning and keyword
search. Keep My Work and other product names as written, and use 注力分野, 依頼,
確認待ち, マイルール, and 設定 for the corresponding navigation labels.
