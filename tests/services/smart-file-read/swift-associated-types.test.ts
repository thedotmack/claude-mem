import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test("a Swift protocol's associated types are listed with its methods", () => {
  const source = 'protocol Store {\n  associatedtype Key\n  associatedtype Item: Equatable = String\n  func load(_ key: Key) -> Item\n}\n';
  const [store] = parseFile(source, 'Store.swift').symbols;
  expect(store.children?.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['type Key', 'type Item', 'method requirement load']);
  expect(unfoldSymbol(source, 'Store.swift', 'Store.Item')).toContain('associatedtype Item: Equatable = String');
}, 120000);
