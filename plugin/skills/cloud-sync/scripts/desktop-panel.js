// macOS JavaScript for Automation, executed as a file with positional arguments.
// No Apple Events, synthetic keys or clipboard access.
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.bindFunction('getppid', ['int', []]);
ObjC.import('ApplicationServices');
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('AXUIElementSetMessagingTimeout', ['int', ['id', 'float']]);
ObjC.bindFunction('AXUIElementCopyElementAtPosition', ['int', ['id', 'float', 'float', 'id*']]);
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
ObjC.bindFunction('AXValueGetValue', ['bool', ['id', 'int', 'void*']]);

const MASCOT_HEADROOM = 26;
const MASCOT_WIDTH = 42;
const MASCOT_HEIGHT = 31;
const MASCOT_RIGHT_OFFSET = 24;
const MASCOT_RECTS = [
  ['#f0eee9', 7, 1, 9, 4],
  ['#f0eee9', 9, 0, 5, 1],
  ['#f0eee9', 6, 2, 11, 3],
  ['#d97757', 8, 3, 3, 1],
  ['#d97757', 6, 7, 10, 7],
  ['#d97757', 4, 9, 2, 3],
  ['#d97757', 16, 9, 2, 2],
  ['#1c1c1b', 8, 9, 1, 2],
  ['#1c1c1b', 13, 9, 1, 2],
  ['#c26344', 7, 14, 2, 3],
  ['#c26344', 10, 14, 2, 3],
  ['#c26344', 13, 14, 2, 3],
];

// Use geometry only, never AXValue, selected text, titles or chat contents.
// Accessibility is optional. Do not request access or activate the agent.
function attribute(element, name) {
  const result = Ref();
  return $.AXUIElementCopyAttributeValue(element, $(name), result) === 0 ? result[0] : null;
}

// CGPoint and CGSize are both pairs of CGFloat on 64-bit macOS. Use
// a sized buffer because JXA's untyped Ref cannot receive a struct.
function frameOf(element) {
  const position = attribute(element, 'AXPosition');
  const size = attribute(element, 'AXSize');
  if (!position || !size) return null;
  const data = $.NSMutableData.dataWithLength(16);
  const type = $.NSValue.valueWithPoint($.NSMakePoint(0, 0)).objCType;
  function pair(value, kind) {
    if (!$.AXValueGetValue(value, kind, data.mutableBytes)) return null;
    return $.NSValue.valueWithBytesObjCType(data.bytes, type).pointValue;
  }
  const origin = pair(position, 1); // kAXValueCGPointType
  const extent = pair(size, 2); // kAXValueCGSizeType
  return origin && extent && { x: origin.x, y: origin.y, width: extent.x, height: extent.y };
}

// Electron exposes the editable text, then several nested boxes for the
// buttons and padding. Choose the widest enclosing row, not the text caret.
function composerRow(bounds, chain) {
  const editor = chain.findIndex(e => e.role === 'AXTextArea' || e.role === 'AXTextField');
  if (editor < 0) return null;
  const field = chain[editor].frame;
  if (!field || field.width < 160 || field.height < 10 ||
      field.y + field.height < bounds.y + bounds.height - 180 ||
      field.y < bounds.y + bounds.height / 2 || field.x < bounds.x ||
      field.x + field.width > bounds.x + bounds.width) return null;
  let row = field;
  for (const { frame } of chain.slice(editor + 1)) {
    if (!frame) continue;
    if (frame.y < field.y - 64 || frame.height > field.height + 120) break;
    if (frame.width > row.width && frame.width <= field.width + 240 &&
        frame.x <= field.x && frame.x + frame.width >= field.x + field.width &&
        frame.y <= field.y && frame.y + frame.height >= field.y + field.height) row = frame;
  }
  return row;
}

function hostFrame(pid, desktop) {
  if (!$.AXIsProcessTrusted()) return null;
  const app = $.AXUIElementCreateApplication(pid);
  $.AXUIElementSetMessagingTimeout(app, 0.08);
  const win = attribute(app, 'AXFocusedWindow');
  const bounds = win && frameOf(win);
  if (!bounds) return null;
  if (!desktop) return { bounds, row: null };
  const deadline = Date.now() + 200;
  function ancestors(node) {
    const chain = [];
    for (let n = 0; node && n < 14 && Date.now() < deadline; n++) {
      const role = ObjC.unwrap(attribute(node, 'AXRole'));
      if (role === 'AXWindow' || role === 'AXWebArea') break;
      chain.push({ role, frame: frameOf(node) });
      node = attribute(node, 'AXParent');
    }
    return composerRow(bounds, chain);
  }
  let row = ancestors(attribute(app, 'AXFocusedUIElement'));
  // Startup may precede keyboard focus. Hit-test only the lower part of
  // the foreground agent window. No events are sent to the agent.
  for (const bottom of [62, 92, 42, 122]) {
    if (row || Date.now() >= deadline) break;
    const node = Ref();
    if ($.AXUIElementCopyElementAtPosition(app, bounds.x + bounds.width / 2,
        bounds.y + bounds.height - bottom, node) === 0) row = ancestors(node[0]);
  }
  return { bounds, row };
}

function bulletRestText(rest) {
  const stripped = String(rest || '').replace(/^\s*(?:—\s*)+/, '').replace(/^\s+/, '');
  return stripped ? ' — ' + stripped : '';
}

function preventPriceSlashBreak(text) {
  return String(text || '').replace(/\$(\d+)\/mo\b/g, '$$$1\u2060/\u2060mo');
}

function fallbackCardHeight(width, payload) {
  const wide = width >= 680;
  const padX = wide ? 20 : 16;
  const padY = 16;
  const markCol = 22 + 12;
  const btnGap = 8;
  const secW = Math.max(76, Math.ceil(((payload && payload.dismissLabel) || 'Not now').length * 7.4) + 28);
  const priW = Math.max(96, Math.ceil(((payload && payload.ctaLabel) || 'Keep syncing').length * 7.6) + 30);
  const textW = Math.max(
    120,
    wide ? width - padX * 2 - markCol - 16 - (secW + btnGap + priW) : width - padX * 2 - markCol,
  );
  const lines = (text, pxPerChar, lineH) =>
    Math.max(1, Math.ceil((text || '').length / Math.max(1, Math.floor(textW / pxPerChar)))) * lineH;
  const headlineH = lines(payload && payload.headline, 7.6, 20);
  const bullets = (payload && Array.isArray(payload.bullets)) ? payload.bullets : [];
  const bulletsH = bullets.reduce((sum, b, idx) => {
    const str = (b && b.bold ? b.bold : '') + bulletRestText(b && b.rest);
    const bLines = Math.max(1, Math.ceil(str.length / Math.max(1, Math.floor((textW - 14) / 6.7))));
    return sum + bLines * 19 + (idx > 0 ? 5 : 0);
  }, 0);
  const footerStr = ((payload && payload.footerPrefix) || '')
    + ((payload && payload.billingLinkLabel) || '')
    + ((payload && payload.footerSuffix) || '');
  const footerH = lines(footerStr, 6.2, 17);
  const contentH = headlineH + 7 + bulletsH + 8 + footerH;
  if (wide) return padY * 2 + Math.max(contentH, 34);
  const stackButtons = secW + btnGap + priW > textW;
  const buttonBlockH = stackButtons ? 34 + 8 + 34 : 34;
  return padY * 2 + contentH + 14 + buttonBlockH;
}

// All calculations here use top-left global coordinates, including on
// displays left of or above the primary display.
function placement(screen, target, measureCardHeight, current = null) {
  const bounds = target ? target.bounds : screen;
  const row = target && target.row;
  const left = Math.max(screen.x, bounds.x);
  const right = Math.min(screen.x + screen.width, bounds.x + bounds.width);
  const top = Math.max(screen.y, bounds.y);
  const bottom = Math.min(screen.y + screen.height, bounds.y + bounds.height);
  // Keep the original control layout while the panel is open. A narrower
  // host may move underneath it, but the controls must stay on screen.
  const width = current ? current.width : Math.floor(Math.min(738, right - left - 40, row ? row.width : Infinity));
  if (width < 320 || width > screen.width || right <= left) return null;
  let cardHeight;
  if (current && typeof current.cardHeight === 'number') cardHeight = current.cardHeight;
  else if (typeof measureCardHeight === 'number') cardHeight = measureCardHeight;
  else if (typeof measureCardHeight === 'function') cardHeight = Math.ceil(measureCardHeight(width));
  else cardHeight = Math.ceil(fallbackCardHeight(width, measureCardHeight));
  const height = cardHeight + MASCOT_HEADROOM;
  if (bottom - top < height + 24) return null;
  const anchor = row || bounds;
  const center = anchor.x + anchor.width / 2;
  const minX = width > right - left ? screen.x : left;
  const maxX = width > right - left ? screen.x + screen.width - width : right - width;
  const x = Math.round(Math.max(minX, Math.min(maxX, center - width / 2)));
  const y = Math.floor(row ? row.y - height - 12 : bottom - height - 84);
  if (y < top || y + height > bottom) return null;
  return { x, y, width, height, cardHeight, headroom: MASCOT_HEADROOM };
}

function panelFrame(host, measureCardHeight, dry, current = null) {
  let target = null;
  const desktop = host === 'com.anthropic.claudefordesktop' || host === 'com.openai.codex';
  if (!dry) {
    try { target = hostFrame($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier, desktop); }
    catch (_) { /* Accessibility unavailable: keep the original screen fallback. */ }
  }
  // Ignore transient missing geometry while the sidebar is animating.
  if (current && (!target || (desktop && !target.row))) return null;
  const screens = $.NSScreen.screens;
  const primaryHeight = screens.objectAtIndex(0).frame.size.height;
  let screen = $.NSScreen.mainScreen.visibleFrame;
  if (target) {
    const anchor = target.row || target.bounds;
    const center = $.NSMakePoint(anchor.x + anchor.width / 2, primaryHeight - anchor.y - anchor.height / 2);
    for (let i = 0; i < screens.count; i++) {
      const display = screens.objectAtIndex(i);
      if ($.NSPointInRect(center, display.frame)) { screen = display.visibleFrame; break; }
    }
  }
  const frame = placement({
    x: screen.origin.x,
    y: primaryHeight - screen.origin.y - screen.size.height,
    width: screen.size.width,
    height: screen.size.height,
  }, target, measureCardHeight, current);
  if (frame) {
    frame.y = primaryHeight - frame.y - frame.height;
    frame.track = !!target;
  }
  return frame;
}

// Window numbers are local to this helper. No titles or content are read.
// Keep the first normal on-screen window of the foreground process as owner.
function ownerState(pid, number, active) {
  const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(16, 0));
  if (!list) return null;
  let top = 0, exists = false;
  for (let i = 0; i < Number(list.count); i++) {
    const row = list.objectAtIndex(i);
    const get = key => Number(ObjC.unwrap(row.objectForKey(key)));
    if (get('kCGWindowOwnerPID') !== pid || get('kCGWindowLayer') !== 0) continue;
    const id = get('kCGWindowNumber');
    if (id === number) exists = true;
    if (!top && get('kCGWindowIsOnscreen') && get('kCGWindowAlpha') > 0) top = id;
  }
  if (!number) return top;
  return !exists ? 'gone' : active && top === number ? 'front' : 'away';
}

function parsePayload(raw) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    if (typeof data.host !== 'string' || !data.host) return null;
    if (typeof data.headline !== 'string' || !data.headline) return null;
    if (!Array.isArray(data.bullets) || data.bullets.length !== 3) return null;
    for (const b of data.bullets) {
      if (!b || typeof b.bold !== 'string' || typeof b.rest !== 'string') return null;
    }
    if (typeof data.footerPrefix !== 'string') return null;
    if (data.billingLinkLabel !== null && typeof data.billingLinkLabel !== 'string') return null;
    if (typeof data.footerSuffix !== 'string') return null;
    if (typeof data.ctaLabel !== 'string' || !data.ctaLabel) return null;
    if (typeof data.dismissLabel !== 'string' || !data.dismissLabel) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function shortcut(code) {
  if (code === 53) return 'dismiss';
  return '';
}

function run(args) {
  const payload = parsePayload(args[0]);
  if (!payload) return 'skip';
  const dry = args[1] || '';
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const front = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
  if (!dry) {
    const deadline = Date.now() + 1500;
    while (front() !== payload.host && Date.now() < deadline) $.NSThread.sleepForTimeInterval(0.1);
    if (front() !== payload.host) return 'not_foreground';
  }
  const parent = Number(payload.parentId || 0);
  const pid = Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier);
  const owner = dry ? 0 : ownerState(pid, 0, true);
  if (!dry && !owner) return 'no_window';

  const point = (x, y) => $.NSMakePoint(x, y);
  const box = (x, y, w, h) => $.NSMakeRect(x, y, w, h);
  const rgb = (hex, alpha = 1) => $.NSColor.colorWithSRGBRedGreenBlueAlpha(
    ((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255, alpha);
  const font = (size, weight) => $.NSFont.systemFontOfSizeWeight(
    size, weight === 'semibold' ? $.NSFontWeightSemibold : weight === 'medium' ? $.NSFontWeightMedium : $.NSFontWeightRegular);

  const cCardFill = rgb(0x1c1c1b);
  const cCardBorder = rgb(0x383836);
  const cTitle = rgb(0xf0eee9);
  const cBody = rgb(0xc8c5bd);
  const cDot = rgb(0x7c7a74);
  const cFooter = rgb(0x82807a);
  const cBilling = rgb(0xa8a59e);
  const cSecFill = rgb(0x363634);
  const cSecText = rgb(0xeceae4);
  const cPriFill = rgb(0xf0eee9);
  const cPriText = rgb(0x181817);

  function attrString(runs, lineHeight) {
    const str = $.NSMutableAttributedString.alloc.init;
    let offset = 0;
    const full = runs.map(r => r.text).join('');
    str.mutableString.setString(full);
    if (lineHeight) {
      const para = $.NSMutableParagraphStyle.alloc.init;
      para.minimumLineHeight = lineHeight;
      para.maximumLineHeight = lineHeight;
      str.addAttributeValueRange($.NSParagraphStyleAttributeName, para, $.NSMakeRange(0, full.length));
    }
    for (const run of runs) {
      const range = $.NSMakeRange(offset, run.text.length);
      str.addAttributeValueRange($.NSFontAttributeName, run.font, range);
      str.addAttributeValueRange($.NSForegroundColorAttributeName, run.color, range);
      if (run.underline) {
        str.addAttributeValueRange($.NSUnderlineStyleAttributeName, $.NSUnderlineStyleSingle, range);
      }
      offset += run.text.length;
    }
    return str;
  }

  function measureText(attributed, maxWidth) {
    const ts = $.NSTextStorage.alloc.init;
    const lm = $.NSLayoutManager.alloc.init;
    const tc = $.NSTextContainer.alloc.initWithContainerSize($.NSMakeSize(maxWidth, 10000));
    tc.lineFragmentPadding = 0;
    lm.addTextContainer(tc);
    ts.addLayoutManager(lm);
    ts.setAttributedString(attributed);
    lm.ensureLayoutForTextContainer(tc);
    const used = lm.usedRectForTextContainer(tc);
    return {
      width: Math.ceil(used.size.width),
      height: Math.ceil(used.size.height),
      lm,
      tc,
    };
  }

  const dismissAttr = attrString([{ text: payload.dismissLabel, font: font(13.5, 'medium'), color: cSecText }]);
  const ctaAttr = attrString([{ text: payload.ctaLabel, font: font(13.5, 'semibold'), color: cPriText }]);
  const secSize = dismissAttr.size;
  const priSize = ctaAttr.size;
  const secW = Math.ceil(secSize.width) + 28;
  const priW = Math.ceil(priSize.width) + 30;
  const btnH = 34;
  const btnGap = 8;

  const headlineAttr = attrString([{ text: payload.headline, font: font(15, 'medium'), color: cTitle }], 20);
  const dotAttr = attrString([{ text: '•', font: font(12, 'regular'), color: cDot }], 18);
  const bulletAttrs = payload.bullets.map(b => attrString([
    { text: b.bold, font: font(13, 'medium'), color: cTitle },
    { text: bulletRestText(b.rest), font: font(13, 'regular'), color: cBody },
  ], 18.7));

  const footerPrefix = preventPriceSlashBreak(payload.footerPrefix);
  const footerRuns = [{ text: footerPrefix, font: font(12, 'regular'), color: cFooter }];
  let billingRange = null;
  if (payload.billingLinkLabel) {
    billingRange = { start: footerPrefix.length, length: payload.billingLinkLabel.length };
    footerRuns.push({ text: payload.billingLinkLabel, font: font(12, 'regular'), color: cBilling, underline: true });
  }
  if (payload.footerSuffix) {
    footerRuns.push({ text: payload.footerSuffix, font: font(12, 'regular'), color: cFooter });
  }
  const footerAttr = attrString(footerRuns, 16.8);

  function computeLayout(width) {
    const wide = width >= 680;
    const padX = wide ? 20 : 16;
    const padY = 16;
    const markSize = 22;
    const markGap = 12;
    const markCol = markSize + markGap;
    const textX = padX + markCol;
    const btnGroupW = secW + btnGap + priW;
    const textW = Math.max(
      120,
      wide ? width - padX * 2 - markCol - 16 - btnGroupW : width - padX * 2 - markCol,
    );

    const headM = measureText(headlineAttr, textW);
    const bulletDotW = 14;
    const bulletMs = bulletAttrs.map(attr => measureText(attr, Math.max(80, textW - bulletDotW)));
    const bulletsH = bulletMs.reduce((sum, m, idx) => sum + m.height + (idx > 0 ? 5 : 0), 0);
    const footerM = measureText(footerAttr, textW);

    const stackButtons = !wide && btnGroupW > textW;
    const buttonBlockH = wide ? 0 : (stackButtons ? btnH + btnGap + btnH : btnH);
    const textBlockH = headM.height + 7 + bulletsH + 8 + footerM.height;
    const contentH = wide ? Math.max(textBlockH, btnH) : (textBlockH + 14 + buttonBlockH);
    const cardHeight = padY * 2 + contentH;
    const panelHeight = cardHeight + MASCOT_HEADROOM;

    // Cocoa bottom-up coordinates inside contentView (0..panelHeight, card at 0..cardHeight)
    const contentTop = cardHeight - padY;
    const markFrame = { x: padX, y: contentTop - 1 - markSize, width: markSize, height: markSize };
    let cursorTop = wide ? cardHeight - (cardHeight - textBlockH) / 2 : contentTop;

    const headlineFrame = { x: textX, y: cursorTop - headM.height, width: textW, height: headM.height };
    cursorTop = headlineFrame.y - 7;

    const bulletFrames = bulletMs.map((m, idx) => {
      if (idx > 0) cursorTop -= 5;
      const y = cursorTop - m.height;
      cursorTop = y;
      return {
        dot: { x: textX, y: y + m.height - 18, width: bulletDotW, height: 18 },
        text: { x: textX + bulletDotW, y, width: textW - bulletDotW, height: m.height },
      };
    });

    cursorTop -= 8;
    const footerFrame = { x: textX, y: cursorTop - footerM.height, width: textW, height: footerM.height };

    let billingButtonFrame = null;
    if (billingRange) {
      const gr = footerM.lm.glyphRangeForCharacterRangeActualCharacterRange(
        $.NSMakeRange(billingRange.start, billingRange.length), null,
      );
      const lr = footerM.lm.boundingRectForGlyphRangeInTextContainer(gr, footerM.tc);
      billingButtonFrame = {
        x: footerFrame.x + lr.origin.x - 1,
        y: footerFrame.y + footerFrame.height - lr.origin.y - lr.size.height - 1,
        width: Math.ceil(lr.size.width) + 2,
        height: Math.ceil(lr.size.height) + 2,
      };
    }

    let dismissFrame, ctaFrame;
    if (wide) {
      const btnY = Math.round((cardHeight - btnH) / 2);
      const ctaX = width - padX - priW;
      const secX = ctaX - btnGap - secW;
      dismissFrame = { x: secX, y: btnY, width: secW, height: btnH };
      ctaFrame = { x: ctaX, y: btnY, width: priW, height: btnH };
    } else if (!stackButtons) {
      const btnY = padY;
      const secX = textX;
      const ctaX = secX + secW + btnGap;
      dismissFrame = { x: secX, y: btnY, width: secW, height: btnH };
      ctaFrame = { x: ctaX, y: btnY, width: priW, height: btnH };
    } else {
      const ctaY = padY;
      const secY = ctaY + btnH + btnGap;
      dismissFrame = { x: textX, y: secY, width: secW, height: btnH };
      ctaFrame = { x: textX, y: ctaY, width: priW, height: btnH };
    }

    const mascotFrame = {
      x: width - MASCOT_RIGHT_OFFSET - MASCOT_WIDTH,
      y: cardHeight + MASCOT_HEADROOM - MASCOT_HEIGHT,
      width: MASCOT_WIDTH,
      height: MASCOT_HEIGHT,
    };

    return {
      wide,
      width,
      cardHeight,
      panelHeight,
      headroom: MASCOT_HEADROOM,
      markFrame,
      headlineFrame,
      bulletFrames,
      footerFrame,
      billingButtonFrame,
      dismissFrame,
      ctaFrame,
      mascotFrame,
      headM,
      bulletMs,
      footerM,
    };
  }

  const measureCardHeight = width => computeLayout(width).cardHeight;
  const frame = panelFrame(payload.host, measureCardHeight, dry);
  if (!frame) return 'no_window';
  const layout = computeLayout(frame.width);
  const { width, height } = frame;
  const rect = $.NSMakeRect(frame.x, frame.y, width, height);

  ObjC.registerSubclass({
    name: 'CloudSyncPanel',
    superclass: 'NSPanel',
    methods: {
      canBecomeKeyWindow: { types: ['bool', []], implementation() { return true; } },
    },
  });
  const panel = $.CloudSyncPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    rect, $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
  panel.floatingPanel = true;
  panel.becomesKeyOnlyIfNeeded = true;
  panel.hidesOnDeactivate = false;
  panel.opaque = false;
  panel.backgroundColor = $.NSColor.clearColor;
  panel.hasShadow = true;

  const body = panel.contentView;
  function paint(w, h, x, y, draw) {
    const image = $.NSImage.alloc.initWithSize($.NSMakeSize(w, h));
    image.lockFocus;
    try { draw(); } finally { image.unlockFocus; }
    const view = $.NSImageView.alloc.initWithFrame(box(x, y, w, h));
    view.image = image;
    body.addSubview(view);
    return view;
  }

  // Card surface + buttons background
  const cardBgView = paint(width, layout.cardHeight, 0, 0, () => {
    const cardRect = box(0.5, 0.5, width - 1, layout.cardHeight - 1);
    const cardPath = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(cardRect, 16, 16);
    cCardFill.setFill;
    cardPath.fill;
    cardPath.lineWidth = 1;
    cCardBorder.setStroke;
    cardPath.stroke;

    const secPath = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(
      box(layout.dismissFrame.x, layout.dismissFrame.y, layout.dismissFrame.width, layout.dismissFrame.height), 9, 9);
    cSecFill.setFill;
    secPath.fill;

    const priPath = $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(
      box(layout.ctaFrame.x, layout.ctaFrame.y, layout.ctaFrame.width, layout.ctaFrame.height), 9, 9);
    cPriFill.setFill;
    priPath.fill;
  });
  cardBgView.setAccessibilityElement(false);

  // Left CMEM mark (22x22)
  if (payload.markPath && $.NSFileManager.defaultManager.fileExistsAtPath(payload.markPath)) {
    const markImg = $.NSImage.alloc.initWithContentsOfFile(payload.markPath);
    if (markImg && !markImg.isNil()) {
      const mf = layout.markFrame;
      const markView = $.NSImageView.alloc.initWithFrame(box(mf.x, mf.y, mf.width, mf.height));
      markView.image = markImg;
      markView.imageScaling = $.NSImageScaleProportionallyUpOrDown;
      markView.setAccessibilityElement(false);
      body.addSubview(markView);
    }
  }

  // Render measured text directly via NSLayoutManager in a flipped image so line breaks and baseline match 1:1.
  // Expose the same plain text through AppKit accessibility so VoiceOver reads headline, bullets, and footer.
  function paintFlipped(w, h, x, y, draw) {
    const image = $.NSImage.alloc.initWithSize($.NSMakeSize(w, h));
    image.lockFocusFlipped(true);
    try { draw(); } finally { image.unlockFocus; }
    const view = $.NSImageView.alloc.initWithFrame(box(x, y, w, h));
    view.image = image;
    body.addSubview(view);
    return view;
  }
  const accessibleViews = [];
  function renderTextBlock(frameRect, attr, m, a11yText) {
    const view = paintFlipped(frameRect.width, frameRect.height, frameRect.x, frameRect.y, () => {
      const gr = m.lm.glyphRangeForTextContainer(m.tc);
      m.lm.drawGlyphsForGlyphRangeAtPoint(gr, point(0, 0));
    });
    if (a11yText) {
      view.setAccessibilityElement(true);
      view.setAccessibilityRole($.NSAccessibilityStaticTextRole);
      view.setAccessibilityLabel(a11yText);
      view.setAccessibilityValue(a11yText);
      accessibleViews.push(view);
    } else {
      view.setAccessibilityElement(false);
    }
    return view;
  }
  const fullFooterText = payload.footerPrefix + (payload.billingLinkLabel || '') + (payload.footerSuffix || '');
  renderTextBlock(layout.headlineFrame, headlineAttr, layout.headM, payload.headline);
  const dotM = measureText(dotAttr, 14);
  layout.bulletFrames.forEach((bf, idx) => {
    renderTextBlock(bf.dot, dotAttr, dotM, '');
    renderTextBlock(bf.text, bulletAttrs[idx], layout.bulletMs[idx], ObjC.unwrap(bulletAttrs[idx].string));
  });
  renderTextBlock(layout.footerFrame, footerAttr, layout.footerM, fullFooterText);

  // Perched pixel mascot (23x17 grid at 42x31pt, 26pt headroom, bottom 5pt on card)
  const pixelImg = $.NSImage.alloc.initWithSize($.NSMakeSize(23, 17));
  pixelImg.lockFocus;
  try {
    for (const [hexStr, px, py, pw, ph] of MASCOT_RECTS) {
      rgb(parseInt(hexStr.slice(1), 16)).setFill;
      $.NSRectFill(box(px, 17 - py - ph, pw, ph));
    }
  } finally {
    pixelImg.unlockFocus;
  }
  const mf = layout.mascotFrame;
  const mascotView = paint(mf.width, mf.height, mf.x, mf.y, () => {
    $.NSGraphicsContext.currentContext.imageInterpolation = $.NSImageInterpolationNone;
    pixelImg.drawInRectFromRectOperationFraction(
      box(0, 0, mf.width, mf.height), $.NSZeroRect, $.NSCompositingOperationSourceOver, 1,
    );
  });
  mascotView.setAccessibilityElement(false);

  let result = '';
  ObjC.registerSubclass({
    name: 'CloudSyncPanelAction',
    methods: {
      'choose:': {
        types: ['void', ['id']],
        implementation(sender) {
          const tag = Number(sender.tag);
          result = ['', 'cta', 'dismiss', 'billing'][tag] || '';
        },
      },
    },
  });
  const target = $.CloudSyncPanelAction.alloc.init;

  function makeButton(title, f, attrTitle, tag, help) {
    const b = $.NSButton.buttonWithTitleTargetAction(title, target, 'choose:');
    b.tag = tag;
    b.frame = box(f.x, f.y, f.width, f.height);
    b.bordered = false;
    b.setButtonType($.NSButtonTypeMomentaryChange);
    if (attrTitle) b.attributedTitle = attrTitle;
    else b.title = '';
    b.toolTip = help;
    b.setAccessibilityLabel(help);
    body.addSubview(b);
    return b;
  }

  const ctaBtn = makeButton(payload.ctaLabel, layout.ctaFrame, ctaAttr, 1, payload.ctaLabel);
  const dismissBtn = makeButton(payload.dismissLabel, layout.dismissFrame, dismissAttr, 2, payload.dismissLabel + ' (Esc)');
  let billingBtn = null;
  if (layout.billingButtonFrame && payload.billingLinkLabel) {
    billingBtn = makeButton('', layout.billingButtonFrame, null, 3, payload.billingLinkLabel);
    billingBtn.transparent = true;
  }

  if (dry === '1' || dry === 'cta') ctaBtn.performClick(null);
  if (dry === '2' || dry === 'dismiss') dismissBtn.performClick(null);
  if ((dry === '3' || dry === 'billing') && billingBtn) billingBtn.performClick(null);

  const eventMask = 0xffffffff;
  function nextEvent(seconds) {
    return app.nextEventMatchingMaskUntilDateInModeDequeue(
      eventMask, $.NSDate.dateWithTimeIntervalSinceNow(seconds), $.NSDefaultRunLoopMode, true);
  }

  if (dry === 'layout') {
    return JSON.stringify({
      width: layout.width,
      cardHeight: layout.cardHeight,
      panelHeight: layout.panelHeight,
      headroom: layout.headroom,
      wide: layout.wide,
      headlineFrame: layout.headlineFrame,
      bulletFrames: layout.bulletFrames,
      bulletTexts: bulletAttrs.map(a => ObjC.unwrap(a.string)),
      accessibleTexts: accessibleViews.map(v => ({
        role: ObjC.unwrap(v.accessibilityRole),
        label: ObjC.unwrap(v.accessibilityLabel),
      })),
      footerFrame: layout.footerFrame,
      billingButtonFrame: layout.billingButtonFrame,
      billingHidden: !billingBtn,
      dismissFrame: layout.dismissFrame,
      ctaFrame: layout.ctaFrame,
      mascotFrame: layout.mascotFrame,
      visible: panel.isVisible,
      key: panel.isKeyWindow,
    });
  }
  if (dry === 'events') {
    const probe = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(
      $.NSEventTypeApplicationDefined, point(0, 0), 0, 0, 0, null, 0, 0, 0);
    app.postEventAtStart(probe, true);
    const e = nextEvent(0.05);
    return e && !e.isNil() && Number(e.type) === Number($.NSEventTypeApplicationDefined) ? 'received' : 'missed';
  }
  if (dry === 'focus') {
    return JSON.stringify([panel.canBecomeKeyWindow, panel.becomesKeyOnlyIfNeeded, panel.isKeyWindow]);
  }
  if (dry === 'keys') {
    return JSON.stringify([shortcut(53), shortcut(36), shortcut(76)]);
  }
  if (dry === 'escape') {
    let clickedKey = false;
    const handleEvent = (type, winNum, keyCode, mods) => {
      if (type === Number($.NSEventTypeLeftMouseDown) && winNum === Number(panel.windowNumber)) {
        panel.makeKeyWindow;
        clickedKey = true;
      }
      if (type === Number($.NSEventTypeKeyDown) && clickedKey &&
          winNum === Number(panel.windowNumber) && !(mods & 0x1e0000) && keyCode === 53) {
        result = shortcut(keyCode);
      }
    };
    handleEvent(Number($.NSEventTypeLeftMouseDown), Number(panel.windowNumber), 0, 0);
    handleEvent(Number($.NSEventTypeKeyDown), Number(panel.windowNumber), 53, 0);
    return JSON.stringify({ clickedKey, result });
  }
  if (dry === 'render') {
    body.layoutSubtreeIfNeeded;
    const rep = body.bitmapImageRepForCachingDisplayInRect(body.bounds);
    body.cacheDisplayInRectToBitmapImageRep(body.bounds, rep);
    const pngData = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $.NSDictionary.dictionary);
    return ObjC.unwrap(pngData.base64EncodedStringWithOptions(0));
  }
  if (dry) return result || 'ready';

  if (front() !== payload.host || ownerState(pid, owner, true) !== 'front') return 'not_foreground';
  panel.orderFrontRegardless;
  let shown = false;
  const opened = Date.now();
  let checkLayout = opened + 500;
  let checkOwner = 0, hidden = false, wasActive = true;
  while (!result) {
    const now = Date.now();
    const active = front() === payload.host &&
      Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) === pid;
    if (now >= checkOwner || active !== wasActive) {
      wasActive = active;
      if (parent && Number($.getppid()) !== parent) break;
      const state = ownerState(pid, owner, active);
      if (state === 'gone') break;
      if (state !== 'front') {
        if (!shown) break;
        if (!hidden) {
          panel.orderOut(null);
          hidden = true;
        }
      } else if (hidden) {
        panel.orderFrontRegardless;
        hidden = false;
        checkLayout = 0;
      }
      checkOwner = now + (active ? 500 : 5000);
    }
    if (hidden) {
      nextEvent(0.15);
      continue;
    }
    if (!shown && panel.isVisible && (Number(panel.occlusionState) & Number($.NSWindowOcclusionStateVisible))) {
      shown = true;
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($('visible\n').dataUsingEncoding($.NSUTF8StringEncoding));
    }
    if (frame.track && Date.now() >= checkLayout && Number($.NSEvent.pressedMouseButtons) === 0) {
      const next = panelFrame(payload.host, measureCardHeight, false, frame);
      if (next && (next.x !== frame.x || next.y !== frame.y)) {
        panel.setFrameOrigin($.NSMakePoint(next.x, next.y));
        frame.x = next.x;
        frame.y = next.y;
      }
      checkLayout = Date.now() + (now - opened < 15000 ? 500 : 1500);
    }
    const e = nextEvent(0.125);
    if (!e || e.isNil()) continue;
    // Allow a deliberate click on the panel surface to grant key focus (without activating the helper app)
    // so Escape can dismiss the card while keeping the host app foregrounded.
    if (Number(e.type) === Number($.NSEventTypeLeftMouseDown) &&
        Number(e.windowNumber) === Number(panel.windowNumber)) {
      panel.makeKeyWindow;
    }
    if (Number(e.type) === Number($.NSEventTypeKeyDown) && panel.isKeyWindow &&
        Number(e.windowNumber) === Number(panel.windowNumber) &&
        !(Number(e.modifierFlags) & 0x1e0000)) {
      const code = Number(e.keyCode);
      if (code === 53) {
        result = shortcut(code);
        continue;
      }
    }
    app.sendEvent(e);
  }
  panel.orderOut(null);
  return result || (shown ? 'shown' : 'skip');
}
