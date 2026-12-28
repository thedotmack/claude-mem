import { afterAll, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const SOURCES: Record<string, string> = {
  'stores.rs': `struct Store;
impl Store {
    pub fn reset(&self) -> u8 { 1 }
}
struct Cache;
impl Cache {
    pub fn reset(&self) -> u8 { 2 }
}
mod net {
    pub mod tcp {
        pub fn reset() -> u8 { 3 }
    }
}
`,
  'stores.php': `<?php
class Session {
  public static function open() { return 1; }
}
class Socket {
  public static function open() { return 2; }
}
`,
};
const root = mkdtempSync(join(tmpdir(), 'cm-scoped-search-'));
for (const [name, source] of Object.entries(SOURCES)) writeFileSync(join(root, name), source);
afterAll(() => rmSync(root, { recursive: true, force: true }));

for (const [query, file, identity, body] of [
  ['Store::reset', 'stores.rs', 'Store.reset', '{ 1 }'],
  ['Cache::reset', 'stores.rs', 'Cache.reset', '{ 2 }'],
  ['net::tcp::reset', 'stores.rs', 'net.tcp.reset', '{ 3 }'],
  ['crate::net::tcp::reset', 'stores.rs', 'net.tcp.reset', '{ 3 }'],
  ['Session::open', 'stores.php', 'Session.open', 'return 1'],
  ['Socket::open', 'stores.php', 'Socket.open', 'return 2'],
]) {
  test(`ranks ${identity} above its namesakes for ${query}`, async () => {
    const result = await searchCodebase(root, query, { filePattern: file });
    const callables = result.matchingSymbols.filter(symbol => symbol.kind === 'method' || symbol.kind === 'function');
    expect(callables[0]?.symbolName).toBe(identity);
    expect(unfoldSymbol(SOURCES[file], file, identity)).toContain(body);
  }, 120000);
}
