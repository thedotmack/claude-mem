import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { parseFile, unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

test('C++ template specializations are part of the outline and own their members', () => {
  const source = [
    'template <typename T> struct Hash;',
    'template <> struct Hash<Key> {',
    '  int get() const { return 1; }',
    '};',
    'template <typename T> class Hash<T*> {',
    '  int get() const { return 2; }',
    '};',
  ].join('\n');
  expect(parseFile(source, 'hash.cpp').symbols.map(symbol => [symbol.kind, symbol.name, symbol.children?.map(child => child.name)]))
    .toEqual([['struct', 'Hash<Key>', ['get']], ['class', 'Hash<T*>', ['get']]]);
  expect(unfoldSymbol(source, 'hash.cpp', 'Hash<T*>.get')).toContain('return 2');
}, 120000);

test('a C++ class defined outside the one that declares it is outlined with its members', () => {
  const source = [
    'namespace ui {',
    'class Widget::Impl {',
    ' public:',
    '  void paint() { ready = true; }',
    '  bool ready = false;',
    '};',
    'struct Widget::State final : Base { int count() const; };',
    'enum class Widget::Mode : int { Idle };',
    'template <typename T> struct List<T>::Node { T value; };',
    'void Widget::paint() { impl_->paint(); }',
    '}',
  ].join('\n');
  const [ui] = parseFile(source, 'widget.cpp').symbols;
  expect(ui.children?.map(symbol => [symbol.kind, symbol.name, symbol.children?.map(child => child.name)])).toEqual([
    ['class', 'Widget::Impl', ['paint']],
    ['struct', 'Widget::State', ['count']],
    ['enum', 'Widget::Mode', undefined],
    ['struct', 'List<T>::Node', []],
    ['function', 'Widget::paint', undefined],
  ]);
  for (const name of ['Widget::Impl', 'Impl']) {
    expect(unfoldSymbol(source, 'widget.cpp', name)).toContain(source.slice(source.indexOf('class'), source.indexOf('struct')).trimEnd());
  }
  expect(unfoldSymbol(source, 'widget.cpp', 'Widget::Impl::paint')).toContain('ready = true');
}, 120000);
