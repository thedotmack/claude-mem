import { describe, expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

describe('Kotlin classes that delegate an interface', () => {
  const source = [
    'class Cache(private val store: Store, size: Int = 1) : Base(size), Store by store {',
    '    constructor(path: String) : this(FileStore(path))',
    '    companion object { fun open() {} }',
    '    override fun get(key: String): String { return key }',
    '}',
    '',
    'internal class Both(a: A, b: B) : A by a, B by wrap(b, listOf(1)) {',
    '    val size: Int get() = 1',
    '}',
    'object Single : Store by MemoryStore("é") { fun clear() {} }',
    'class Plain(a: A) : A by a',
  ].join('\n');

  test('keep their own signature and every member', () => {
    expect(parseFile(source, 'Cache.kt').symbols.map(symbol => [symbol.signature, symbol.children?.map(child => child.name)])).toEqual([
      ['class Cache(private val store: Store, size: Int = 1) : Base(size), Store by store', ['constructor(path: String)', 'open', 'get']],
      ['internal class Both(a: A, b: B) : A by a, B by wrap(b, listOf(1))', ['size']],
      ['object Single : Store by MemoryStore("é")', ['clear']],
      ['class Plain(a: A) : A by a', []],
    ]);
  }, 120000);

  test('unfold with the delegate in the text', () => {
    expect(unfoldSymbol(source, 'Cache.kt', 'Cache')).toContain('Store by store {\n    constructor');
  }, 120000);

  test('a delegated property after a class without a body is not one', () => {
    const properties = 'class Id(val value: Int)\nval first: Lazy by lazy { helper() }\nfun after() {}\n';
    expect(parseFile(properties, 'Id.kt').symbols.map(symbol => symbol.signature)).toEqual(['class Id(val value: Int)', 'fun after()']);
  }, 120000);
});
