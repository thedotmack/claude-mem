import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const repoRoot = join(import.meta.dir, '../..');
const scriptPath = join(repoRoot, 'plugin/skills/cloud-sync/scripts/desktop-panel.js');
const colorMarkPath = join(repoRoot, 'plugin/skills/cloud-sync/assets/cmem-mark.png');
const monoMarkPath = join(repoRoot, 'plugin/skills/cloud-sync/assets/cmem-mark-white.png');

const source = readFileSync(scriptPath, 'utf8');
const {
  placement,
  composerRow,
  hostFrame,
  ownerState,
  parsePayload,
  shortcut,
  fallbackCardHeight,
  bulletRestText,
  preventPriceSlashBreak,
} = runInNewContext(
  source + '\n;({placement,composerRow,hostFrame,ownerState,parsePayload,shortcut,fallbackCardHeight,bulletRestText,preventPriceSlashBreak})',
  { ObjC: { import() {}, bindFunction() {} }, $: { AXIsProcessTrusted: () => false } },
);

const screen = { x: 0, y: 33, width: 1728, height: 1039 };
const bounds = { ...screen, height: 1084 };

const track1Payload = {
  host: 'com.anthropic.claudefordesktop',
  clientLabel: 'Claude',
  track: 'billing',
  headerArm: 'H1',
  ctaArm: 'keep_syncing',
  headline: 'Turn 4,210 memories into one brain across every AI.',
  bullets: [
    { bold: 'Stop re-teaching every AI how you think', rest: ' — your rules, style, and preferences follow you automatically' },
    { bold: 'One searchable timeline across all your agents', rest: ' — review every decision and fix in Work View from any browser or phone' },
    { bold: 'Own your memory across whatever AI comes next', rest: ' — months of context never stay trapped inside one app or laptop' },
  ],
  footerPrefix: 'Trial ends Dec 31 (6 days left) · Local memories always stay free · $0 today ($12/mo after) in ',
  billingLinkLabel: 'Billing',
  footerSuffix: '.',
  ctaLabel: 'Keep syncing',
  dismissLabel: 'Not now',
  markPath: colorMarkPath,
  parentId: 1,
};

const track2Payload = {
  host: 'com.openai.codex',
  clientLabel: 'Codex',
  track: 'connect',
  headerArm: null,
  ctaArm: null,
  headline: 'Finish connecting this computer',
  bullets: [
    { bold: "Sync this computer's local memories", rest: ' — link this install so your work is backed up to Cloud Sync' },
    { bold: 'Share context across every agent', rest: ' — search the same timeline in Claude, Codex, ChatGPT, and Work View' },
    { bold: 'Takes less than a minute', rest: ' — approve this device in your browser to start syncing automatically' },
  ],
  footerPrefix: 'Your Cloud Sync account is ready · Local memories always stay free.',
  billingLinkLabel: null,
  footerSuffix: '',
  ctaLabel: 'Finish connecting',
  dismissLabel: 'Not now',
  markPath: colorMarkPath,
  parentId: 1,
};

test('bundled PNG logo marks exist with locked 128x122 dimensions', () => {
  for (const assetPath of [colorMarkPath, monoMarkPath]) {
    expect(existsSync(assetPath)).toBe(true);
    const buf = readFileSync(assetPath);
    expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(buf.readUInt32BE(16)).toBe(128);
    expect(buf.readUInt32BE(20)).toBe(122);
  }
});

test('desktop-panel.js contains zero tracking tags or Wrapped script references', () => {
  expect(source).not.toMatch(/\?from=|utm_|renewal_source=/);
  expect(source).not.toContain('skills/2026');
});

test('parsePayload validates Track 1 & Track 2 payloads and rejects malformed input', () => {
  expect(parsePayload(JSON.stringify(track1Payload))).toEqual(track1Payload);
  expect(parsePayload(JSON.stringify(track2Payload))).toEqual(track2Payload);
  expect(parsePayload('')).toBeNull();
  expect(parsePayload('{bad')).toBeNull();
  expect(parsePayload(JSON.stringify({ ...track1Payload, bullets: [] }))).toBeNull();
  expect(parsePayload(JSON.stringify({ ...track1Payload, billingLinkLabel: 123 }))).toBeNull();
  expect(shortcut(53)).toBe('dismiss');
  expect(shortcut(36)).toBe('');
});

for (const sidebar of [0, 288, 375]) {
  test(`anchors 12pt above composer with 26pt mascot headroom for ${sidebar}pt sidebar`, () => {
    const x = (bounds.width + sidebar - 768) / 2;
    const row = { x, y: 1033, width: 768, height: 44 };
    const detected = composerRow(bounds, [
      { role: 'AXTextArea', frame: { x: x + 44, y: 1045, width: 716, height: 21 } },
      { role: 'AXGroup', frame: { ...row, x: x + 36, width: 724 } },
      { role: 'AXGroup', frame: row },
      { role: 'AXGroup', frame: { ...row, height: 76 } },
      { role: 'AXGroup', frame: bounds },
    ]);
    expect(detected).toEqual(row);
    const card = placement(screen, { bounds, row: detected }, track1Payload);
    expect(card.width).toBe(738);
    expect(card.headroom).toBe(26);
    expect(card.height).toBe(card.cardHeight + 26);
    expect(Math.abs(card.x + card.width / 2 - (bounds.width + sidebar) / 2)).toBeLessThanOrEqual(0.5);
    expect(card.y + card.height).toBe(row.y - 12);
  });
}

test('dynamic height grows cleanly for narrow widths and never clips', () => {
  const wideH = fallbackCardHeight(738, track1Payload);
  const midH = fallbackCardHeight(520, track1Payload);
  const narrowH = fallbackCardHeight(320, track1Payload);
  expect(wideH).toBeGreaterThan(120);
  expect(midH).toBeGreaterThan(wideH);
  expect(narrowH).toBeGreaterThan(midH);
});

test('bulletRestText normalizes leading em-dash so bullets never render double em-dash', () => {
  expect(bulletRestText(' — your rules, style, and preferences follow you automatically')).toBe(
    ' — your rules, style, and preferences follow you automatically',
  );
  expect(bulletRestText('your rules, style, and preferences follow you automatically')).toBe(
    ' — your rules, style, and preferences follow you automatically',
  );
  expect(bulletRestText(' —  — duplicated')).toBe(' — duplicated');
  expect(bulletRestText('')).toBe('');

  const bareRestPayload = {
    ...track1Payload,
    bullets: track1Payload.bullets.map(b => ({ bold: b.bold, rest: b.rest.replace(/^\s*—\s*/, '') })),
  };
  for (const width of [320, 520, 738]) {
    expect(fallbackCardHeight(width, track1Payload)).toBe(fallbackCardHeight(width, bareRestPayload));
  }
});

test('preventPriceSlashBreak keeps $12/mo together across line wraps', () => {
  expect(preventPriceSlashBreak('$0 today ($12/mo after) in ')).toBe('$0 today ($12\u2060/\u2060mo after) in ');
  expect(preventPriceSlashBreak('No price here')).toBe('No price here');
});

test('supports windowed composers on displays above and left of the main monitor', () => {
  const external = { x: -1094, y: -1050, width: 1920, height: 1050 };
  const window = { x: -850, y: -1000, width: 1024, height: 865 };
  const row = { x: -512, y: -300, width: 580, height: 110 };
  const panel = placement(external, { bounds: window, row }, 180);
  expect(panel).toEqual({
    x: -512,
    y: -300 - (180 + 26) - 12,
    width: 580,
    height: 206,
    cardHeight: 180,
    headroom: 26,
  });
});

test('ignores other controls, avoids clipping and falls back without Accessibility', () => {
  expect(composerRow(bounds, [{ role: 'AXButton', frame: bounds }])).toBeNull();
  expect(composerRow(bounds, [{ role: 'AXTextField', frame: { x: 100, y: 50, width: 320, height: 44 } }])).toBeNull();
  expect(hostFrame(1, true)).toBeNull();
  const fallback = placement(screen, null, 180);
  expect(fallback).toEqual({
    x: 495,
    y: screen.y + screen.height - 206 - 84,
    width: 738,
    height: 206,
    cardHeight: 180,
    headroom: 26,
  });
  const tooNarrow = { x: 100, y: 150, width: 300, height: 600 };
  expect(placement(screen, { bounds: tooNarrow }, 180)).toBeNull();
});

test('a visible panel follows a narrower or wider composer keeping width and cardHeight stable', () => {
  const row = { x: 624, y: 1033, width: 768, height: 44 };
  const initial = placement(screen, { bounds, row }, track1Payload);
  for (const width of [580, 850]) {
    const moved = placement(screen, { bounds, row: { ...row, width } }, track1Payload, initial);
    expect(moved.width).toBe(initial.width);
    expect(moved.cardHeight).toBe(initial.cardHeight);
    expect(moved.height).toBe(initial.height);
    expect(moved.x + moved.width / 2).toBe(row.x + width / 2);
    expect(moved.y + moved.height).toBe(row.y - 12);
  }
  expect(placement(screen, { bounds: { ...bounds, width: 700 } }, track1Payload, initial).x).toBe(0);
});

test('returns to the same window only, even with two windows of one app', () => {
  const rows = [12, 34].map(id => ({
    objectForKey: (key: string) => ({
      kCGWindowOwnerPID: 42,
      kCGWindowLayer: 0,
      kCGWindowNumber: id,
      kCGWindowIsOnscreen: 1,
      kCGWindowAlpha: 1,
    } as Record<string, number>)[key],
  }));
  const state = runInNewContext(source + '\n;ownerState', {
    ObjC: { import() {}, bindFunction() {}, castRefToObject: (x: any) => x, unwrap: (x: any) => x },
    $: { CGWindowListCopyWindowInfo: () => ({ count: rows.length, objectAtIndex: (i: number) => rows[i] }) },
  });
  const id = state(42, 0, true);
  expect(id).toBe(12);
  expect(state(42, id, true)).toBe('front');
  expect(state(42, id, false)).toBe('away');
  rows.reverse();
  expect(state(42, id, true)).toBe('away');
  rows.reverse();
  expect(state(42, id, true)).toBe('front');
  rows.shift();
  expect(state(42, id, true)).toBe('gone');
});

for (const [label, payload] of [['Track 1 billing', track1Payload], ['Track 2 connect', track2Payload]] as const) {
  test.skipIf(process.platform !== 'darwin')(`AppKit measures dynamic height and non-clipping layout for ${label}`, () => {
    for (const width of [320, 380, 480, 680, 738]) {
      const probe = source + `\npanelFrame = (_, measure) => placement({x:0,y:0,width:${width + 40},height:1200}, null, measure);`;
      const child = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', probe, JSON.stringify(payload), 'layout'], {
        encoding: 'utf8',
        timeout: 10000,
      });
      if (child.status !== 0) throw Error(child.stderr || String(child.error));
      const res = JSON.parse(child.stdout);
      expect(res.width).toBe(width);
      expect(res.wide).toBe(width >= 680);
      expect(res.headroom).toBe(26);
      expect(res.panelHeight).toBe(res.cardHeight + 26);
      expect(res.visible || res.key).toBe(false);
      expect(res.billingHidden).toBe(payload.billingLinkLabel === null);
      expect(res.bulletTexts).toEqual(
        payload.bullets.map(b => `${b.bold} — ${b.rest.replace(/^\s*—\s*/, '')}`),
      );
      for (const bulletText of res.bulletTexts) {
        expect(bulletText).not.toContain(' —  — ');
        expect(bulletText.match(/ — /g)?.length).toBe(1);
      }
      expect(res.accessibleTexts).toEqual([
        { role: 'AXStaticText', label: payload.headline },
        ...res.bulletTexts.map((label: string) => ({ role: 'AXStaticText', label })),
        {
          role: 'AXStaticText',
          label: `${payload.footerPrefix}${payload.billingLinkLabel ?? ''}${payload.footerSuffix}`,
        },
      ]);

      // Mascot sits top-right 24pt from right edge, 26pt headroom, bottom 5pt overlapping card
      expect(res.mascotFrame).toEqual({
        x: width - 24 - 42,
        y: res.cardHeight + 26 - 31,
        width: 42,
        height: 31,
      });

      // No clipping or out-of-bounds controls inside card (0..cardHeight)
      expect(res.headlineFrame.y + res.headlineFrame.height).toBeLessThanOrEqual(res.cardHeight - 16);
      expect(res.footerFrame.y).toBeGreaterThanOrEqual(16);
      expect(res.dismissFrame.y).toBeGreaterThanOrEqual(16);
      expect(res.ctaFrame.y).toBeGreaterThanOrEqual(16);
      expect(res.ctaFrame.x + res.ctaFrame.width).toBeLessThanOrEqual(width - (res.wide ? 20 : 16));

      if (res.wide) {
        expect(res.footerFrame.x + res.footerFrame.width).toBeLessThan(res.dismissFrame.x);
      } else {
        expect(res.footerFrame.y).toBeGreaterThan(Math.max(res.dismissFrame.y + res.dismissFrame.height, res.ctaFrame.y + res.ctaFrame.height));
      }

      if (payload.billingLinkLabel) {
        expect(res.billingButtonFrame).not.toBeNull();
        expect(res.billingButtonFrame.width).toBeGreaterThan(20);
        expect(res.billingButtonFrame.height).toBeGreaterThan(10);
      } else {
        expect(res.billingButtonFrame).toBeNull();
      }
    }
  }, 30000);
}

test.skipIf(process.platform !== 'darwin')('AppKit dry-run actions, events, focus, keys, and offscreen render', () => {
  const runDry = (payload: object, mode: string) => {
    const child = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', scriptPath, JSON.stringify(payload), mode], {
      encoding: 'utf8',
      timeout: 10000,
    });
    if (child.status !== 0) throw Error(child.stderr || String(child.error));
    return child.stdout.trim();
  };

  expect(runDry(track1Payload, 'events')).toBe('received');
  expect(JSON.parse(runDry(track1Payload, 'focus'))).toEqual([true, true, false]);
  expect(JSON.parse(runDry(track1Payload, 'keys'))).toEqual(['dismiss', '', '']);
  expect(JSON.parse(runDry(track1Payload, 'escape'))).toEqual({ clickedKey: true, result: 'dismiss' });
  expect(runDry(track1Payload, 'cta')).toBe('cta');
  expect(runDry(track1Payload, 'dismiss')).toBe('dismiss');
  expect(runDry(track1Payload, 'billing')).toBe('billing');
  expect(runDry(track2Payload, 'cta')).toBe('cta');
  expect(runDry(track2Payload, 'dismiss')).toBe('dismiss');
  expect(runDry(track2Payload, 'billing')).toBe('ready');

  const bareRestPayload = {
    ...track1Payload,
    bullets: track1Payload.bullets.map(b => ({ bold: b.bold, rest: b.rest.replace(/^\s*—\s*/, '') })),
  };
  const bareLayout = JSON.parse(runDry(bareRestPayload, 'layout'));
  expect(bareLayout.bulletTexts).toEqual(
    track1Payload.bullets.map(b => `${b.bold}${b.rest}`),
  );
  for (const bulletText of bareLayout.bulletTexts) {
    expect(bulletText).not.toContain(' —  — ');
  }

  const pngBuf = Buffer.from(runDry(track1Payload, 'render'), 'base64');
  expect(pngBuf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  expect(pngBuf.readUInt32BE(16)).toBeGreaterThanOrEqual(738);
}, 30000);
