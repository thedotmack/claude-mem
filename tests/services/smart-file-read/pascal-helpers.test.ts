import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('Delphi class and record helpers own their methods', () => {
  const source = `unit Helpers;
interface
type
  TListHelper = class helper for TList
    procedure Shuffle;
  end;
  TStringHelper = record helper for string
    function Reversed: string;
  end;
implementation
procedure TListHelper.Shuffle;
begin
  Randomize;
end;
function TStringHelper.Reversed: string;
begin
  Result := ReverseString(Self);
end;
end.`;
  expect(parseFile(source, 'Helpers.pas').symbols.map(symbol => [symbol.name, symbol.children?.map(child => child.name)]))
    .toEqual([['TListHelper', ['Shuffle']], ['TStringHelper', ['Reversed']]]);
  expect(unfoldSymbol(source, 'Helpers.pas', 'TStringHelper.Reversed')).toContain('ReverseString(Self)');
}, 120000);
