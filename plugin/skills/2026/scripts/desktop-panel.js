// macOS JavaScript for Automation, executed as a file with positional arguments.
// AppKit only. No accessibility, Apple Events, synthetic keys or clipboard access.
ObjC.import('AppKit');

function run(args) {
  const [host, command, headline, summary, compact, dry, markPath] = args;
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const front = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
  // A session can start before macOS finishes switching applications.
  if (!dry) {
    const deadline = Date.now() + 1500;
    while (front() !== host && Date.now() < deadline) $.NSThread.sleepForTimeInterval(0.1);
    if (front() !== host) return 'skip';
  }
  const screen = $.NSScreen.mainScreen.visibleFrame;
  const width = Math.min(738, screen.size.width - 40);
  const wide = width >= 680;
  const strip = compact && wide;
  const height = strip ? 52 : compact ? 92 : wide ? 96 : 122;
  const rect = $.NSMakeRect(screen.origin.x + (screen.size.width - width) / 2, screen.origin.y + 84, width, height);
  ObjC.registerSubclass({
    name: 'WrappedPanel', superclass: 'NSPanel',
    methods: {
      canBecomeKeyWindow: { types: ['bool', []], implementation() { return true; } },
    },
  });
  const panel = $.WrappedPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    rect, $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
  panel.floatingPanel = true;
  panel.becomesKeyOnlyIfNeeded = true;
  panel.hidesOnDeactivate = false;
  panel.opaque = false;
  panel.backgroundColor = $.NSColor.clearColor;
  panel.hasShadow = true;
  const body = panel.contentView;
  const point = (x,y) => $.NSMakePoint(x,y);
  const box = (x,y,w,h) => $.NSMakeRect(x,y,w,h);
  const rgb = hex => $.NSColor.colorWithSRGBRedGreenBlueAlpha(
    ((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255, 1);
  function gradient(values) {
    const colors = $.NSMutableArray.alloc.init;
    values.forEach(hex => colors.addObject(rgb(hex)));
    return $.NSGradient.alloc.initWithColors(colors);
  }
  const foil = gradient([0xf6bde3,0xacf0ff,0xbcb8ff,0xfff0b7,0xacffdb,0xf7c2e2]);
  const navy = gradient([0x202039,0x101120,0x090a13]);
  const white = rgb(0xffffff), ink = rgb(0x0c1021), ice = rgb(0xacf0ff), silver = rgb(0xcfd4e6);
  const font = (size, bold) => bold ? $.NSFont.boldSystemFontOfSize(size) : $.NSFont.systemFontOfSize(size);
  function styled(text, face, color) {
    const attrs = $.NSMutableDictionary.alloc.init;
    attrs.setObjectForKey(face, $.NSFontAttributeName);
    attrs.setObjectForKey(color, $.NSForegroundColorAttributeName);
    const value = $.NSMutableAttributedString.alloc.init;
    value.mutableString.setString(text);
    value.addAttributesRange(attrs, $.NSMakeRange(0,text.length));
    return value;
  }
  function chromatic(text, face) {
    const value = styled(text, face, ice);
    for (let i=0; i<text.length; i++) {
      value.addAttributeValueRange($.NSForegroundColorAttributeName,
        foil.interpolatedColorAtLocation(i/(text.length-1)), $.NSMakeRange(i,1));
    }
    return value;
  }
  function label(text, x, y, size, color, bold, shine) {
    const view = $.NSTextField.labelWithString('');
    const face = font(size,bold);
    view.attributedStringValue = shine ? chromatic(text,face) : styled(text,face,color);
    view.sizeToFit;
    view.setFrameOrigin(point(x,y));
    body.addSubview(view);
    return view;
  }
  function paint(w, h, draw) {
    const image = $.NSImage.alloc.initWithSize($.NSMakeSize(w,h));
    image.lockFocus;
    try { draw(); } finally { image.unlockFocus; }
    const view = $.NSImageView.alloc.initWithFrame(box(0,0,w,h));
    view.image = image;
    body.addSubview(view);
    return view;
  }
  const left = compact || width < 440 ? 18 : 106;
  const row = strip ? 10 : wide ? 29 : 13;
  const cta = box(wide ? width-160 : left, row, 118, wide && !compact ? 38 : 32);
  const support = box(wide ? width-283 : left+126, row, 116, cta.size.height);
  paint(width, height, () => {
    const rounded = (r, radius) => $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(r,radius,radius);
    foil.drawInBezierPathAngle(rounded(box(1,1,width-2,height-2),13),-22);
    const inset = compact ? 3 : 4;
    navy.drawInBezierPathAngle(rounded(box(inset,inset,width-inset*2,height-inset*2),10),-30);
    foil.drawInBezierPathAngle(rounded(cta,8),-32);
  });

  const reduced = $.NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  const snow = [];
  let mark;
  if (compact) {
    label('❄  Wrapped', left, height-35, 14, ice, true, true);
  } else {
    const title = width < 480 ? 'Your 2026 Wrapped' : headline;
    label(title, left, height-(wide ? 45 : 38), width >= 725 ? 18 : 16, white, true);
    if (left > 20) {
      for (let i=0; i<9; i++) snow.push(label(i%3===0?'❄':'·',0,0,9,ice));
      // Rasterize the pilot's pixel coordinates once, then move only the
      // small image and snow layers. No per-frame drawing across the bridge.
      const colors = [null, rgb(0xff9430), white, rgb(0x7affb3)];
      const dots = JSON.parse(ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(markPath,$.NSUTF8StringEncoding,null)));
      const inks = Array.from({length:101}, (_,i)=>foil.interpolatedColorAtLocation(i/100));
      mark = paint(68,68,()=>{
        for (const [x,y,kind] of dots) {
          const shade = Math.max(0,Math.min(100,Math.floor((x+y-64)*1.12+50)));
          (colors[kind] || inks[shade]).setFill;
          $.NSRectFill(box(2+x,66-y,1.15,1.15));
        }
      });
    }
  }
  function animate(seconds) {
    if (!mark) return;
    const phase = seconds*2.8;
    const base = height/2;
    mark.setFrameOrigin(point(21+2*Math.sin(phase),base-34+3*Math.sin(phase*2)));
    snow.forEach((flake,i)=>flake.setFrameOrigin(point(12+i*29%78+2*Math.sin(phase+i),
      base+32-(i*17+phase*74/(4*Math.PI))%74)));
  }
  animate(0);

  // Borderless shortcut field. Only a click gives this nonactivating panel
  // keyboard focus. Never observe keys in the agent's own composer.
  const field = $.NSTextField.textFieldWithString('');
  field.bordered = false;
  field.drawsBackground = false;
  field.textColor = white;
  field.appearance = $.NSAppearance.appearanceNamed($.NSAppearanceNameDarkAqua);
  field.font = font(14,false);
  const start = compact ? 122 : left;
  const end = wide ? support.origin.x - 5 : width - 37;
  const shortcuts = 'Enter opens X · /2026 + Enter opens your recap · Esc hides Wrapped for good';
  const stats = end-start < 205 ? summary.split(' · ')[0] : summary;
  field.placeholderAttributedString = compact ? styled(stats,field.font,silver) : chromatic(stats,field.font);
  field.frame = box(start,compact ? height-39 : height-(wide ? 74 : 68),end-start,22);
  field.toolTip = 'Click here for shortcuts. ' + shortcuts;
  field.usesSingleLineMode = true;
  field.setAccessibilityLabel('Wrapped shortcuts. Enter opens X. Type /2026 and press Enter for your recap. Escape hides Wrapped for good.');
  body.addSubview(field);
  let result = '';
  ObjC.registerSubclass({
    name: 'WrappedAction',
    methods: {
      'choose:': { types: ['void', ['id']], implementation(sender) {
        const tag = Number(sender.tag);
        result = ['', 'open', 'dismiss', 'thread'][tag] || '';
      } },
    },
  });
  const target = $.WrappedAction.alloc.init;
  function button(title, frame, face, color, tag, help) {
    const b = $.NSButton.buttonWithTitleTargetAction(title, target, 'choose:');
    b.tag = tag;
    b.frame = frame;
    b.bordered = false;
    b.attributedTitle = styled(title,face,color);
    b.toolTip = help;
    b.setAccessibilityLabel(help);
    body.addSubview(b);
    if (dry === String(tag)) b.performClick(null);
    return b;
  }
  const mono = $.NSFont.monospacedSystemFontOfSizeWeight(14,$.NSFontWeightBold);
  const orange = rgb(0xffa35c);
  const recap = button('View recap',cta,mono,ink,1,'Open your private 2026 recap (/2026 then Enter)');
  const close = button('×',box(width-34,strip ? 12 : height-34,28,28),font(18,false),white,2,'Hide Wrapped for good on this profile (Esc)');
  const thread = button('Support on X  ↗',support,font(13,true),orange,3,'Open the launch thread on X (Enter)');
  // Display key equivalents only when the panel is ready to receive them.
  function showKeys(active) {
    recap.attributedTitle = styled(active ? 'Recap  /2026 ↵' : 'View recap',active ? font(13,true) : mono,ink);
    close.attributedTitle = styled(active ? 'Esc' : '×',font(active ? 11 : 18,false),white);
    thread.attributedTitle = styled(active ? 'Open X  ↵' : 'Support on X  ↗',font(13,true),orange);
  }
  let focused = false;
  function shortcut(code, value) {
    if (code === 53) return 'dismiss';
    if (code !== 36 && code !== 76) return '';
    if (value === '') return 'thread';
    if (value === '/2026' || value === command) return 'open';
    return '';
  }
  // JXA rounds the 64-bit NSEventMaskAny to a value with no mouse or key bits.
  // This exact integer includes every event type used by the panel.
  const eventMask = 0xffffffff;
  function nextEvent(seconds) {
    return app.nextEventMatchingMaskUntilDateInModeDequeue(
      eventMask, $.NSDate.dateWithTimeIntervalSinceNow(seconds), $.NSDefaultRunLoopMode, true);
  }
  if (dry === 'events') {
    // Exercise AppKit's private queue without sending input to any other app.
    const probe = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(
      $.NSEventTypeApplicationDefined, point(0, 0), 0, 0, 0, null, 0, 0, 0);
    app.postEventAtStart(probe, true);
    const e = nextEvent(0.05);
    return e && !e.isNil() && Number(e.type) === Number($.NSEventTypeApplicationDefined) ? 'received' : 'missed';
  }
  if (dry === 'focus') return JSON.stringify([panel.canBecomeKeyWindow, field.needsPanelToBecomeKey,
    panel.becomesKeyOnlyIfNeeded, panel.isKeyWindow, field.acceptsFirstResponder]);
  if (dry === 'keys') return JSON.stringify([shortcut(36, ''), shortcut(36, '/2026'),
    shortcut(53, ''), shortcut(36, '/202'), shortcut(76, command)]);
  if (dry) return result || 'ready';
  if (front() !== host) return 'skip';
  panel.orderFrontRegardless;
  const opened = Date.now();
  // Allow 15 s to read the welcome, 10 s for the shorter reminder and 30 s for keyboard input.
  while (!result && Date.now() - opened < (panel.isKeyWindow ? 30000 : compact ? 10000 : 15000) && front() === host) {
    if (mark && !reduced) animate((Date.now()-opened)/1000);
    // At most 25 idle animation frames per second. Input wakes the loop immediately.
    const e = nextEvent(mark && !reduced ? 0.04 : 0.2);
    if (!e || e.isNil()) continue;
    if (Number(e.type) === Number($.NSEventTypeKeyDown) && panel.isKeyWindow &&
        Number(e.windowNumber) === Number(panel.windowNumber) && !field.currentEditor.isNil() &&
        !(Number(e.modifierFlags) & 0x1e0000)) {
      const code = Number(e.keyCode);
      if (code === 36 || code === 76 || code === 53) {
        result = shortcut(code, ObjC.unwrap(field.currentEditor.string));
        if (!result) $.NSBeep();
        continue;
      }
    }
    app.sendEvent(e);
    const editing = panel.isKeyWindow && !field.currentEditor.isNil();
    if (editing !== focused) {
      focused = editing;
      showKeys(focused);
    }
  }
  panel.orderOut(null);
  return result;
}
