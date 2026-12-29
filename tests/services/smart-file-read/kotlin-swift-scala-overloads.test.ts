import { expect } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol, type CodeSymbol } from '../../../src/services/smart-file-read/parser.js';
import { searchCodebase } from '../../../src/services/smart-file-read/search.js';

const names = (symbols?: CodeSymbol[]) => symbols?.map(symbol => symbol.name);

test('Kotlin overloads unfold by their listed names and the bare name opens the first', () => {
  const source = `class Store {
  fun find(id: Int): String = "by id"
  fun find(name: String = "any", vararg tags: String): String = "by name"
  fun <T> find(
    key: T,
  ): String = "by key"
}
fun load(path: String) = "from path"
fun load(id: Int) = "from id"`;
  const file = parseFile(source, 'Store.kt');
  expect(names(file.symbols)).toEqual(['Store', 'load(path: String)', 'load(id: Int)']);
  expect(names(file.symbols[0].children)).toEqual([
    'find(id: Int)', 'find(name: String = "any", vararg tags: String)', 'find( key: T, )',
  ]);
  for (const [name, body] of [
    ['Store.find(id: Int)', 'by id'],
    ['Store.find(name: String = "any", vararg tags: String)', 'by name'],
    ['Store.find( key: T, )', 'by key'],
    ['Store.find', 'by id'],
    ['find', 'by id'],
    ['load(id: Int)', 'from id'],
    ['load', 'from path'],
  ]) expect(unfoldSymbol(source, 'Store.kt', name)).toContain(`"${body}"`);
}, 120000);

test('Kotlin extensions that differ by receiver are listed with it', () => {
  const source = `fun String.shout() = "text"
fun List<Int>.shout() = "numbers"
fun Int?.shout() = "maybe"
fun shout(times: Int) = "plain"`;
  expect(names(parseFile(source, 'Shout.kt').symbols))
    .toEqual(['extension String.shout()', 'extension List<Int>.shout()', 'extension Int?.shout()', 'shout(times: Int)']);
  for (const [name, body] of [
    ['extension String.shout()', 'text'], ['extension List<Int>.shout()', 'numbers'], ['extension Int?.shout()', 'maybe'],
    ['shout(times: Int)', 'plain'], ['shout', 'text'],
  ]) expect(unfoldSymbol(source, 'Shout.kt', name)).toContain(`"${body}"`);
}, 120000);

test('Swift overloads are listed with their argument labels and types', () => {
  const source = `class Library {
  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows }
  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell { cell }
  func add<T>(_ item: T) where T: Book { addBook }
  func add<T>(_ item: T) where T: Film { addFilm }
  func run(_ count: Int = 1) { runCount }
  func run(
    _ label: String,
    values: Int...
  ) async throws { runLabel }
  init(name: String) {}
}
func log(_ text: String) { logText }
func log(_ code: Int) { logCode }`;
  const file = parseFile(source, 'Library.swift');
  expect(names(file.symbols)).toEqual(['Library', 'log(_ text: String)', 'log(_ code: Int)']);
  const rows = 'tableView(_ tableView: UITableView, numberOfRowsInSection section: Int)';
  const cell = 'tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath)';
  expect(names(file.symbols[0].children)).toEqual([
    rows, cell, 'add<T>(_ item: T) where T: Book', 'add<T>(_ item: T) where T: Film',
    'run(_ count: Int)', 'run(_ label: String, values: Int...)', 'init(name: String)',
  ]);
  for (const [name, body] of [
    [`Library.${rows}`, '{ rows }'], [`Library.${cell}`, '{ cell }'], ['Library.tableView', '{ rows }'],
    ['Library.add<T>(_ item: T) where T: Film', '{ addFilm }'], ['Library.add', '{ addBook }'],
    ['Library.run(_ label: String, values: Int...)', '{ runLabel }'], ['run', '{ runCount }'],
    ['log(_ code: Int)', '{ logCode }'], ['log', '{ logText }'],
  ]) expect(unfoldSymbol(source, 'Library.swift', name)).toContain(body);
}, 120000);

test('Swift overloads spread over a type and its extensions keep the bare name on the first', () => {
  const source = `class Screen {
  func show(_ title: String) { showTitle }
}
extension Screen: Alerts {
  func show(alert: Alert) { showAlert }
}
extension Screen {
  func hide() { hideAll }
}`;
  const symbols = parseFile(source, 'Screen.swift').symbols;
  expect(symbols.map(symbol => names(symbol.children))).toEqual([['show(_ title: String)'], ['show(alert: Alert)'], ['hide']]);
  expect(unfoldSymbol(source, 'Screen.swift', 'Screen.show')).toContain('{ showTitle }');
  expect(unfoldSymbol(source, 'Screen.swift', 'Screen.show(alert: Alert)')).toContain('{ showAlert }');
}, 120000);

test('Swift requirement overloads stay apart from the implementation beside them', () => {
  const source = `protocol Source {
  func item(_ index: Int) -> Int
  func item(_ key: String) -> Int
}
extension Source {
  func item(_ index: Int) -> Int { 42 }
}`;
  const symbols = parseFile(source, 'Source.swift').symbols;
  expect(symbols.map(symbol => names(symbol.children)))
    .toEqual([['requirement item(_ index: Int)', 'requirement item(_ key: String)'], ['item']]);
  expect(unfoldSymbol(source, 'Source.swift', 'Source.item')).toContain('42');
  expect(unfoldSymbol(source, 'Source.swift', 'Source.requirement item(_ key: String)')).toContain('_ key: String');
  const requirement = unfoldSymbol(source, 'Source.swift', 'Source.requirement item');
  expect(requirement).toContain('_ index: Int');
  expect(requirement).not.toContain('42');
}, 120000);

test('Scala overloads are listed with every parameter list', () => {
  const source = `class Codec {
  def read(id: Int)(implicit base: Int): Int = id
  def read(id: Int)(name: String): Int = base
  def write[T](
    value: T
  )(using out: Sink): Unit
  def write(value: String): Unit
  def size: Int = 7
  def size(scale: Int): Int = scale
}`;
  expect(names(parseFile(source, 'Codec.scala').symbols[0].children)).toEqual([
    'read(id: Int)(implicit base: Int)', 'read(id: Int)(name: String)',
    'requirement write( value: T )(using out: Sink)', 'requirement write(value: String)', 'size', 'size(scale: Int)',
  ]);
  for (const [name, body] of [
    ['Codec.read(id: Int)(name: String)', '= base'], ['Codec.read', '= id'],
    ['Codec.requirement write(value: String)', 'value: String'], ['Codec.write', 'value: T'],
    ['Codec.size', '= 7'], ['Codec.size(scale: Int)', '= scale'],
  ]) expect(unfoldSymbol(source, 'Codec.scala', name)).toContain(body);
}, 120000);

test('a Scala companion stays apart when either side overloads the shared member', () => {
  const single = (owner: string) => `${owner} Color {
  def mix(weight: Int): Int = ${owner}One
}`;
  const overloaded = (owner: string) => `${owner} Color {
  def mix(weight: Int): Int = ${owner}One
  def mix(name: String): Int = ${owner}Two
}`;
  for (const [type, companion] of [
    [overloaded('class'), single('object')],
    [single('class'), overloaded('object')],
  ]) for (const source of [`${type}\n${companion}`, `${companion}\n${type}`]) {
    expect(names(parseFile(source, 'Color.scala').symbols).sort()).toEqual(['Color', 'object Color']);
    expect(unfoldSymbol(source, 'Color.scala', 'Color.mix')).toContain('classOne');
    expect(unfoldSymbol(source, 'Color.scala', 'object Color.mix')).toContain('objectOne');
  }
}, 120000);

test('search results for Kotlin, Swift and Scala overloads each open their own body', async () => {
  const sources = {
    'Store.kt': 'class Store {\n  fun find(id: Int) = 1\n  fun find(name: String) = 2\n}\nfun Store.find(id: Int) = 3\nfun Store.find(name: String) = 4',
    'Store.swift': 'class Store {\n  func find(id: Int) { one }\n  func find(name: String) { two }\n}',
    'Store.scala': 'class Store {\n  def find(id: Int) = 1\n  def find(name: String) = 2\n}',
  };
  const directory = mkdtempSync(join(tmpdir(), 'cm-function-overloads-'));
  try {
    for (const [path, source] of Object.entries(sources)) writeFileSync(join(directory, path), source);
    const hits = (await searchCodebase(directory, 'find')).matchingSymbols;
    expect(hits.length).toBe(8);
    for (const hit of hits) {
      const source = sources[hit.filePath as keyof typeof sources];
      expect(unfoldSymbol(source, hit.filePath, hit.symbolName)).toContain(source.split('\n')[hit.lineStart]);
    }
  } finally { rmSync(directory, { recursive: true, force: true }); }
}, 120000);

test('functions without an overload keep their bare names', () => {
  for (const [path, source] of Object.entries({
    'One.kt': 'class One {\n  fun String.shout() = 1\n  fun load(id: Int) = 2\n}\nfun load() = 3',
    'One.swift': 'class One {\n  func shout<T>(_ a: T) {}\n  func load(id: Int) {}\n}\nfunc load() {}',
    'One.scala': 'class One {\n  def shout(a: Int)(b: Int) = 1\n  def load(id: Int) = 2\n}\nobject Two {\n  def load() = 3\n}',
  })) {
    const symbols = parseFile(source, path).symbols;
    expect(names(symbols[0].children)).toEqual(['shout', 'load']);
    expect(symbols.flatMap(symbol => [symbol, ...symbol.children ?? []]).map(symbol => symbol.name).join()).not.toContain('(');
  }
}, 120000);
