import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Kotlin properties with a getter or setter of their own are listed and unfold whole', () => {
  const source = `class Cart(private val items: List<Int>) {
  val size: Int
    get() = items.size
  var label: String = "cart"
    // trimmed on the way in
    get() { val shown = field; return shown }
    set(value) {
      field = value.trim()
    }
  var limit: Int = 0
    set(value) { field = value }
  val plain = 1
  var hidden: Int = 1
    private set
}
val Cart.empty: Boolean get() = size == 0
`;
  const file = parseFile(source, 'Cart.kt');
  expect(file.symbols.map(symbol => `${symbol.kind} ${symbol.name}`)).toEqual(['class Cart', 'property empty']);
  expect(file.symbols[0].children?.map(symbol => `${symbol.kind} ${symbol.signature}`)).toEqual([
    'property val size: Int', 'property var label: String = "cart"', 'property var limit: Int = 0',
  ]);
  expect(file.symbols[1].signature).toBe('val Cart.empty: Boolean');
  expect(unfoldSymbol(source, 'Cart.kt', 'Cart.size')).toEndWith('get() = items.size');
  expect(unfoldSymbol(source, 'Cart.kt', 'label')).toContain('field = value.trim()\n    }');
  expect(unfoldSymbol(source, 'Cart.kt', 'label')).not.toContain('limit');
  expect(unfoldSymbol(source, 'Cart.kt', 'limit')).toContain('field = value');
}, 120000);
