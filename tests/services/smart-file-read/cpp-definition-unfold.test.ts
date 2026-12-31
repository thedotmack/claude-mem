import { expect } from 'bun:test';
import { nativeTest as test } from './native-prerequisite.js';
import { unfoldSymbol } from '../../../src/services/smart-file-read/parser.js';

const source = `namespace app::ui {
class Widget {
 public:
  void draw();
  void resize(int by = 1);
  void hide();
  void add(int a);
  void add(long a);
  void elsewhere();
};
void Widget::draw() { paint(); }
void Widget::resize(int by) { grow(by); }
void Widget::add(int a) { one(a); }
void Widget::add(long a) { two(a); }
}
void app::ui::Widget::hide() { vanish(); }
`;

test('the short name of a C++ method unfolds its definition, not the line that declares it', () => {
  for (const [name, code] of [
    ['draw', 'paint();'], ['Widget.draw', 'paint();'], ['resize', 'grow(by);'], ['hide', 'vanish();'],
    ['add(int a)', 'one(a);'], ['Widget.add(long a)', 'two(a);'],
  ]) expect(unfoldSymbol(source, 'widget.cpp', name)).toContain(code);
}, 120000);

test('the listed name still unfolds the declaration, and so does a method defined elsewhere', () => {
  expect(unfoldSymbol(source, 'widget.cpp', 'app::ui.Widget.draw')).toEndWith('void draw();');
  expect(unfoldSymbol(source, 'widget.cpp', 'elsewhere')).toEndWith('void elsewhere();');
}, 120000);
