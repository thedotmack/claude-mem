import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { formatFoldedView, parseFile } from '../../../src/services/smart-file-read/parser.js';

const cases: [string, string, string[]][] = [
  ['index.ts', "export * from './a';\nexport * as b from './b';\nexport { c } from './c';\nexport type { D } from './d';\nconst e = 1;\nexport { e };\nexport const f = 2;",
    ["export * from './a';", "export * as b from './b';", "export { c } from './c';", "export type { D } from './d';"]],
  ['index.js', "import z from './z';\nexport * from './a';\nexport { c } from './c';", ["import z from './z';", "export * from './a';", "export { c } from './c';"]],
  ['future.py', 'from __future__ import annotations\nimport os', ['from __future__ import annotations', 'import os']],
  ['theme.scss', '@use "colors";\n@forward "mixins";\n@import "legacy";', ['@use "colors";', '@forward "mixins";', '@import "legacy";']],
  ['lib.rs', 'extern crate alloc;\nuse alloc::vec::Vec;', ['extern crate alloc;', 'use alloc::vec::Vec;']],
];

for (const [file, source, imports] of cases) {
  test(`${file}: every statement that names another module is an import`, () => {
    expect(parseFile(source, file).imports).toEqual(imports);
  }, 120000);
}

test('a barrel file does not outline as empty', () => {
  expect(formatFoldedView(parseFile("export * from './a';", 'index.ts'))).toContain("export * from './a';");
}, 120000);
