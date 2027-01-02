import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('methods of a generic Pascal class get their body, next to a plain class of the same name', () => {
  const source = [
    'unit Boxes;',
    'interface',
    'type',
    '  TBox = class',
    '    procedure Push;',
    '  end;',
    '  TBox<T: class> = class',
    '    procedure Push(const Item: T);',
    '    function Map<R>(F: TFunc<T, R>): R;',
    '  end;',
    '  TPair<K, V> = record',
    '    procedure Swap;',
    '  end;',
    'implementation',
    'procedure TBox.Push;',
    'begin',
    "  Log('plain');",
    'end;',
    'procedure TBox<T>.Push(const Item: T);',
    'begin',
    "  Log('generic');",
    'end;',
    'function TBox<T>.Map<R>(F: TFunc<T, R>): R;',
    'begin',
    '  Result := F(FItem);',
    'end;',
    'procedure TPair<K, V>.Swap;',
    'begin',
    "  Log('swap');",
    'end;',
    'end.',
  ].join('\n');
  expect(parseFile(source, 'Boxes.pas').symbols.map(symbol => [
    symbol.name, symbol.children?.map(child => `${child.name} L${child.lineStart + 1}-${child.lineEnd + 1}`),
  ])).toEqual([
    ['TBox', ['Push L15-18']],
    ['TBox', ['Push L19-22', 'Map L23-26']],
    ['TPair', ['Swap L27-30']],
  ]);
  expect(unfoldSymbol(source, 'Boxes.pas', 'TPair.Swap')).toContain("Log('swap');");
  expect(unfoldSymbol(source, 'Boxes.pas', 'Map')).toContain('Result := F(FItem);');
}, 120000);
