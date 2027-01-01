import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const cases: Array<[file: string, source: string, name: string, text: string]> = [
  ['mysql.sql', 'CREATE TABLE `orders` (id int);\nCREATE TABLE `users` (id int);\n', 'users', 'CREATE TABLE `users`'],
  ['postgres.sql', 'CREATE TABLE public."Items" (id int);\n', 'public.Items', 'CREATE TABLE public."Items"'],
  ['handlers.ts', "export const handlers = {\n  'user.deleted': () => 1,\n  'user.created': () => 2,\n};\n", 'user.created', '=> 2'],
  ['CartTest.kt', 'class CartTest {\n    fun `adds two items`() { check(2) }\n}\n', 'CartTest.adds two items', 'check(2)'],
];

for (const [file, source, name, text] of cases) {
  test(`${file}: a quoted name unfolds without its quotes`, () => {
    expect(unfoldSymbol(source, file, name)).toContain(text);
  }, 120000);
}

test('a name that matches as written comes before a quoted one', () => {
  const source = 'CREATE TABLE "users" (quoted int);\nCREATE TABLE users (plain int);\n';
  expect(unfoldSymbol(source, 'both.sql', 'users')).toContain('plain');
  expect(unfoldSymbol(source, 'both.sql', '"users"')).toContain('quoted');
}, 120000);
