import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('SQL procedures are listed next to functions', () => {
  const source = [
    'CREATE FUNCTION total() RETURNS int LANGUAGE sql AS $$ SELECT 1; $$;',
    'CREATE OR REPLACE PROCEDURE app.archive(days int) LANGUAGE sql AS $$ DELETE FROM orders; $$;',
  ].join('\n');
  expect(parseFile(source, 'schema.sql').symbols.map(symbol => `${symbol.kind} ${symbol.name}`))
    .toEqual(['function total', 'function app.archive']);
  expect(unfoldSymbol(source, 'schema.sql', 'app.archive')).toContain('DELETE FROM orders');
}, 120000);
