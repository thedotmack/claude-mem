import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('SQL materialized views, types and triggers are part of the outline', () => {
  const source = [
    'CREATE TABLE orders (id int);',
    'CREATE MATERIALIZED VIEW daily AS SELECT id FROM orders;',
    "CREATE TYPE app.mood AS ENUM ('ok', 'bad');",
    'CREATE TRIGGER touch AFTER INSERT ON orders FOR EACH ROW EXECUTE FUNCTION bump();',
  ].join('\n');
  expect(parseFile(source, 'schema.sql').symbols.map(symbol => `${symbol.kind} ${symbol.name}`))
    .toEqual(['class orders', 'class daily', 'type app.mood', 'function touch']);
  expect(unfoldSymbol(source, 'schema.sql', 'touch')).toContain('EXECUTE FUNCTION bump()');
}, 120000);
