import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('a Qt class keeps its constructor and does not list Q_PROPERTY as a method', () => {
  const source = [
    'class Player : public QObject',
    '{',
    '    Q_OBJECT',
    '',
    'public:',
    '    explicit Player(QObject *parent = nullptr);',
    '    ~Player();',
    'public slots:',
    '    void play();',
    '};',
    'class Slider : public QWidget {',
    '    Q_OBJECT',
    '    Q_PROPERTY(int value READ value WRITE setValue',
    '               NOTIFY valueChanged(int))',
    'public:',
    '    int value() const { return m_value; }',
    '};',
  ].join('\n');
  const symbols = parseFile(source, 'player.h').symbols;
  expect(symbols.map(symbol => [symbol.name, symbol.children?.map(child => child.name)])).toEqual([
    ['Player', ['Player', '~Player', 'play']],
    ['Slider', ['value']],
  ]);
  expect(symbols[0].children?.[0].signature).toBe('explicit Player(QObject *parent = nullptr);');
}, 120000);

test('an Unreal macro is not a method, and the comment above it documents the member below', () => {
  const source = [
    '// The player.',
    'UCLASS(config=Game)',
    'class MYGAME_API AHero : public ACharacter',
    '{',
    '\tGENERATED_BODY()',
    'public:',
    '\tAHero();',
    '\t/** Fires once. */',
    '\tUFUNCTION(BlueprintCallable, Category = "Combat")',
    '\tvoid Fire(int32 Count);',
    '\tUPROPERTY(EditAnywhere)',
    '\tfloat Speed;',
    '};',
  ].join('\n');
  const [hero] = parseFile(source, 'Hero.h').symbols;
  expect(hero.children?.map(child => [child.name, child.jsdoc])).toEqual([['AHero', undefined], ['Fire', '/** Fires once. */']]);
  expect(hero.jsdoc).toBe('// The player.');
  expect(unfoldSymbol(source, 'Hero.h', 'Fire')).toContain('Fires once. */\n\tUFUNCTION(BlueprintCallable, Category = "Combat")\n\tvoid Fire');
}, 120000);
