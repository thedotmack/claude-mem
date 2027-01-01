import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile } from '../../../src/services/smart-file-read/parser.js';

test('a Pascal signature does not run on to the first comment or GUID', () => {
  const source = [
    'unit Main;',
    'interface',
    'type',
    '  TMainForm = class(TForm)',
    '    Button: TButton;',
    '    procedure ButtonClick(Sender: TObject);',
    '  private',
    '    { Private declarations }',
    '    FCount: Integer;',
    '  end;',
    '  IStore = interface(IInterface)',
    "    ['{11111111-2222-3333-4444-555555555555}']",
    '    procedure Clear;',
    '  end;',
    'implementation',
    'end.',
  ].join('\n');
  expect(parseFile(source, 'Main.pas').symbols.map(symbol => symbol.signature)).toEqual([
    'TMainForm = class(TForm)',
    'IStore = interface(IInterface)',
  ]);
}, 120000);
