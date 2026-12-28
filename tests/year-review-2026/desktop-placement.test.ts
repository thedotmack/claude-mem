import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

// Exercise the actual JXA geometry functions on every platform. Don't start
// AppKit or request any permissions from a developer or a CI runner.
const source = readFileSync(join(import.meta.dir, '../../plugin/skills/2026/scripts/desktop-panel.js'), 'utf8');
const { placement, composerRow, hostFrame, fitSummary } = runInNewContext(
  source + '\n;({placement,composerRow,hostFrame,fitSummary})',
  { ObjC: { import() {}, bindFunction() {} }, $: { AXIsProcessTrusted: () => false } },
);

const screen = { x: 0, y: 33, width: 1728, height: 1039 };
const bounds = { ...screen, height: 1084 };

test('selects a complete segment by measured width, including fractional cell padding', () => {
  const fit = (width: number, summary: string, fullWidth: number) => {
    const field = {
      frame: { size: { width } }, placeholderAttributedString: '',
      get cell() { return { cellSize: { width: this.placeholderAttributedString === summary ? fullWidth : 136 } }; },
    };
    fitSummary(field, summary, (text: string) => text);
    return field.placeholderAttributedString;
  };
  const full = 'Remember day one? · 12,847 memories';
  expect(fit(213, full, 258.17)).toBe('Remember day one?');
  expect(fit(258, full, 258.17)).toBe('Remember day one?');
  expect(fit(259, full, 258.17)).toBe(full);
  expect(fit(270, 'Remember day one? · 1,234,567 memories', 278.42)).toBe('Remember day one?');
  expect(fit(161, 'One last trip down memory lane?', 215.88)).toBe('Your 2026 recap');
});

// Use real AppKit cells on macOS. The fixture changes only the available
// screen width and the existing offscreen layout probe's return value.
for (const compact of [false, true]) for (const layout of ['single', 'dual']) {
  test.skipIf(process.platform !== 'darwin')(`AppKit fits the ${layout} ${compact ? 'compact' : 'startup'} line`, () => {
    const summary = compact ? 'Remember day one? · 12,847 memories' : '12,847 memories · 247 days';
    const probe = source.replace("if (dry === 'layout') {", `if (dry === 'layout') {
      const line = ObjC.unwrap(field.placeholderAttributedString.string);
      const needed = field.cell.cellSize.width;
      field.placeholderAttributedString = styled(summary, field.font, silver);
      return JSON.stringify({width, line, needed, space: field.frame.size.width,
        full: field.cell.cellSize.width, visible: panel.isVisible, key: panel.isKeyWindow});`);
    for (const width of [320, 372, 440, 480, 680, 725, 738]) {
      const script = probe + `\npanelFrame = (_, compact) => placement({x:0,y:0,width:${width + 40},height:1000},null,compact);`;
      const child = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, 'test', '/2026',
        'Your 2026 CMEM Wrapped is ready.', summary, compact ? 'compact' : '', 'layout',
        join(import.meta.dir, '../../plugin/skills/2026/assets/winter-mark.json'), layout],
        { encoding: 'utf8', timeout: 5000 });
      if (child.status !== 0) throw Error(child.stderr || String(child.error));
      const result = JSON.parse(child.stdout);
      expect(result.width).toBe(width);
      expect(result.visible || result.key).toBe(false);
      expect(result.needed).toBeLessThanOrEqual(result.space);
      expect(result.line).toBe(result.full <= result.space ? summary : summary.split(' · ')[0]);
    }
  }, 30000);
}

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
  expect(hostFrame(1, true)).toBeNull();
  expect(placement(screen, null, false)).toEqual({x:495, y:892, width:738, height:96});
  const narrow = {x:100,y:150,width:300,height:600};
  expect(placement(screen, {bounds:narrow}, false)).toBeNull();
  const window = {x:300,y:90,width:900,height:710};
  expect(placement(screen, {bounds:window}, true)).toEqual({x:381,y:664,width:738,height:52});
});

for (const host of ['com.apple.Terminal','com.googlecode.iterm2','com.mitchellh.ghostty','com.github.wez.wezterm']) {
  test(`anchors to the moving ${host} window without reading the terminal pane`, () => {
    const window = {x:120, y:90, width:900, height:632};
    const display = {origin:{x:0,y:0},size:{width:1728,height:1117}};
    const api = {
      NSWorkspace: {sharedWorkspace:{frontmostApplication:{processIdentifier:42}}},
      NSScreen: {screens:{count:1,objectAtIndex:()=>({frame:display,visibleFrame:display})},
        mainScreen:{visibleFrame:display}},
      NSMakePoint: (x:number,y:number)=>({x,y}), NSPointInRect:()=>true,
      AXIsProcessTrusted:()=>true, AXUIElementCreateApplication:()=>({}), AXUIElementSetMessagingTimeout:()=>{},
    };
    const attrs:string[] = [];
    // Inject native geometry at the AX boundary, keeping the production
    // host selection, bounds and screen coordinate conversions intact.
    const getFrame = runInNewContext(source + `
      attribute = (_,key) => { attrs.push(key); return {}; };
      frameOf = () => testWindow;
      panelFrame;
    `, { ObjC:{import(){},bindFunction(){}}, $:api, testWindow:window, attrs });
    for (const compact of [false,true]) {
      const card = getFrame(host,compact,false);
      expect(card.x+card.width/2).toBe(window.x+window.width/2);
      expect(display.size.height-card.y).toBe(window.y+window.height-84);
      expect(card.height).toBe(compact ? 52 : 96);
      window.x += 125;
      window.y += 80;
      window.width = 700;
      const moved = getFrame(host,compact,false,card);
      expect(moved.width).toBe(card.width);
      expect(moved.x+moved.width/2).toBe(window.x+window.width/2);
      expect(display.size.height-moved.y).toBe(window.y+window.height-84);
      window.width = 900;
    }
    expect(attrs).toEqual(Array(4).fill('AXFocusedWindow'));
  });
}

test('a visible popup follows a narrower or wider composer and stays on screen', () => {
  for (const compact of [true, false]) {
    const row = {x:624, y:1033, width:768, height:44};
    const card = placement(screen, {bounds, row}, compact);
    for (const width of [580, 850]) {
      const moved = placement(screen, {bounds, row:{...row, width}}, compact, card);
      expect(moved.width).toBe(card.width);
      expect(moved.x + moved.width/2).toBe(row.x + width/2);
      expect(moved.y + moved.height).toBe(row.y - 12);
    }
    expect(placement(screen, {bounds:{...bounds,width:700}}, compact, card).x).toBe(0);
  }
});

test('return only to the same window, even with two windows of one app', () => {
  const rows = [12, 34].map(id=>({objectForKey:(key:string) => ({
    kCGWindowOwnerPID: 42, kCGWindowLayer: 0, kCGWindowNumber: id, kCGWindowIsOnscreen: 1, kCGWindowAlpha: 1,
  } as Record<string,number>)[key]}));
  const state = runInNewContext(source + '\n;ownerState', {
    ObjC: { import() {}, bindFunction() {}, castRefToObject:(x:any)=>x, unwrap:(x:any)=>x },
    $: { CGWindowListCopyWindowInfo:()=>({count:rows.length,objectAtIndex:(i:number)=>rows[i]}) },
  });
  const id = state(42,0,true);
  expect(id).toBe(12);
  expect(state(42,id,true)).toBe('front');
  expect(state(42,id,false)).toBe('away');
  rows.reverse();
  expect(state(42,id,true)).toBe('away');
  rows.reverse();
  expect(state(42,id,true)).toBe('front');
  rows.shift();
  expect(state(42,id,true)).toBe('gone');
});
