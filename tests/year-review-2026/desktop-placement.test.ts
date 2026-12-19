import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

// Exercise the actual JXA geometry functions on every platform. Don't start
// AppKit or request any permissions from a developer or a CI runner.
const source = readFileSync(join(import.meta.dir, '../../plugin/skills/2026/scripts/desktop-panel.js'), 'utf8');
const { placement, composerRow, composerFrame } = runInNewContext(
  source + '\n;({placement,composerRow,composerFrame})',
  { ObjC: { import() {}, bindFunction() {} }, $: { AXIsProcessTrusted: () => false } },
);

const screen = { x: 0, y: 33, width: 1728, height: 1039 };
const bounds = { ...screen, height: 1084 };

for (const sidebar of [0, 288, 375]) {
  test(`anchors both layouts to the full composer with a ${sidebar}pt sidebar`, () => {
    const x = (bounds.width + sidebar - 768) / 2;
    const row = { x, y: 1033, width: 768, height: 44 };
    const detected = composerRow(bounds, [
      { role: 'AXTextArea', frame: { x: x+44, y: 1045, width: 716, height: 21 } },
      { role: 'AXGroup', frame: { ...row, x: x+36, width: 724 } },
      { role: 'AXGroup', frame: row },
      { role: 'AXGroup', frame: { ...row, height: 76 } },
      { role: 'AXGroup', frame: bounds },
    ]);
    expect(detected).toEqual(row);
    for (const compact of [false, true]) {
      const card = placement(screen, {bounds, row: detected}, compact);
      expect(card.width).toBe(738);
      expect(card.height).toBe(compact ? 52 : 96);
      expect(Math.abs(card.x + card.width/2 - (bounds.width + sidebar)/2)).toBeLessThanOrEqual(0.5);
      expect(card.y + card.height).toBe(row.y - 12);
    }
  });
}

test('supports windowed composers on displays above and left of the main monitor', () => {
  const external = { x: -1094, y: -1050, width: 1920, height: 1050 };
  const window = { x: -850, y: -1000, width: 1024, height: 865 };
  const row = { x: -512, y: -300, width: 580, height: 110 };
  const compact = placement(external, { bounds: window, row }, true);
  expect(compact).toEqual({ x: -512, y: -404, width: 580, height: 92 });
});

test('ignores other controls, avoids clipping and falls back without Accessibility', () => {
  expect(composerRow(bounds, [{ role:'AXButton', frame:bounds }])).toBeNull();
  expect(composerRow(bounds, [{ role:'AXTextField', frame:{x:100,y:50,width:320,height:44} }])).toBeNull();
  expect(composerFrame(1)).toBeNull();
  expect(placement(screen, null, false)).toEqual({x:495, y:892, width:738, height:96});
  const narrow = {x:100,y:150,width:300,height:600};
  expect(placement(screen, {bounds:narrow}, false)).toBeNull();
  const window = {x:300,y:90,width:900,height:710};
  expect(placement(screen, {bounds:window}, true)).toEqual({x:381,y:664,width:738,height:52});
});
