import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';
const source = "/** target */\nfunction unrelated() { return 1; }\nfunction handle(target) { return target; }\n";
const filename = "a-docs.js";
describe("smart-search-relevance", () => {
 test('reproduces the native production behavior', () => {
  const file = parseFile(source, filename);
  expect(file.symbols.map(s => s.name)).toEqual(['unrelated', 'handle']);
 }, 120000);
 test('keeps the result usable through batch search and unfold', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cm-smart-search-relevance-'));
  try {
   writeFileSync(join(dir, filename), source);

   const result = await searchCodebase(dir, "target", { maxResults: 1 });
   const match = result.matchingSymbols.find(s => s.symbolName === "handle");
   expect(match).toBeDefined();
   expect(result.matchingSymbols[0].symbolName).toBe('handle');
   expect(unfoldSymbol(source, filename, match!.symbolName)).toContain("target");
  } finally { rmSync(dir, { recursive: true, force: true }); }
 }, 120000);
});

test('ranks exact names above text-only matches under a one-result budget', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'cm-score-name-'));
 try {
  writeFileSync(join(dir, 'owned.js'), '/** target */\nfunction unrelated() {}\nfunction target() {}');
  const result = await searchCodebase(dir, 'target', { maxResults: 1 });
  expect(result.matchingSymbols.map(s => s.symbolName)).toEqual(['target']);
 } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120000);

test('breaks equal relevance by qualified identity so the named owner keeps its slot', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'cm-score-owner-'));
 try {
  // Alpha.run, Beta and Beta.run all score the same on their own names, so
  // only the qualified name tells the requested owner apart.
  writeFileSync(join(dir, 'owners.js'), 'class Alpha {\n  run() { return 1; }\n}\nclass Beta {\n  run() { return 2; }\n}\n');
  const result = await searchCodebase(dir, 'Beta.run', { maxResults: 2 });
  expect(result.matchingSymbols.map(s => s.symbolName)).toEqual(['Beta', 'Beta.run']);
 } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120000);

test('keeps an exact snake_case method ahead of a longer name at the result limit', async () => {
 const dir = mkdtempSync(join(tmpdir(), 'cm-score-exact-'));
 try {
  const source = `class Client:
    def fetch_users(self):
        return [1, 2]

    def fetch_user(self):
        return 1
`;
  writeFileSync(join(dir, 'users.py'), source);
  const result = await searchCodebase(dir, 'fetch_user', { maxResults: 1 });
  expect(result.matchingSymbols.map(s => s.symbolName)).toEqual(['Client.fetch_user']);
  expect(unfoldSymbol(source, 'users.py', result.matchingSymbols[0].symbolName)).toContain('return 1');
 } finally { rmSync(dir, { recursive: true, force: true }); }
}, 120000);
