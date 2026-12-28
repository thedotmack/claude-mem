// macOS JavaScript for Automation, executed as a file with positional arguments.
// No Apple Events, synthetic keys or clipboard access.
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.bindFunction('getppid', ['int', []]);
ObjC.import('ApplicationServices');
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']]);
ObjC.bindFunction('AXUIElementSetMessagingTimeout', ['int', ['id','float']]);
ObjC.bindFunction('AXUIElementCopyElementAtPosition', ['int', ['id','float','float','id*']]);
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id*']]);
ObjC.bindFunction('AXValueGetValue', ['bool', ['id','int','void*']]);
// Use geometry only, never AXValue, selected text, titles or chat contents.
// Accessibility is optional. Do not request access or activate the agent.
function attribute(element, name) {
  const result = Ref();
  return $.AXUIElementCopyAttributeValue(element, $(name), result) === 0 ? result[0] : null;
}
// CGPoint and CGSize are both pairs of CGFloat on 64-bit macOS. Use
// a sized buffer because JXA's untyped Ref cannot receive a struct.
function frameOf(element) {
  const position = attribute(element,'AXPosition');
  const size = attribute(element,'AXSize');
  if (!position || !size) return null;
  const data = $.NSMutableData.dataWithLength(16);
  const type = $.NSValue.valueWithPoint($.NSMakePoint(0,0)).objCType;
  function pair(value, kind) {
    if (!$.AXValueGetValue(value,kind,data.mutableBytes)) return null;
    return $.NSValue.valueWithBytesObjCType(data.bytes,type).pointValue;
  }
  const origin = pair(position, 1); // kAXValueCGPointType
  const extent = pair(size, 2); // kAXValueCGSizeType
  return origin && extent && {x:origin.x, y:origin.y, width:extent.x, height:extent.y};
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
  for (const {frame} of chain.slice(editor + 1)) {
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
  const win = attribute(app,'AXFocusedWindow');
  const bounds = win && frameOf(win);
  if (!bounds) return null;
  // A terminal owns the entire character grid. Only use its window bounds,
  // never inspect the terminal pane, scrollback or cursor.
  if (!desktop) return {bounds, row:null};
  const deadline = Date.now() + 200;
  function ancestors(node) {
    const chain = [];
    for (let n=0; node && n<14 && Date.now()<deadline; n++) {
      const role = ObjC.unwrap(attribute(node,'AXRole'));
      if (role === 'AXWindow' || role === 'AXWebArea') break;
      chain.push({role,frame:frameOf(node)});
      node = attribute(node,'AXParent');
    }
    return composerRow(bounds,chain);
  }
  let row = ancestors(attribute(app,'AXFocusedUIElement'));
  // Startup may precede keyboard focus. Hit-test only the lower part of
  // the foreground agent window. No events are sent to the agent.
  for (const bottom of [62, 92, 42, 122]) {
    if (row || Date.now() >= deadline) break;
    const node = Ref();
    if ($.AXUIElementCopyElementAtPosition(app, bounds.x + bounds.width/2,
        bounds.y + bounds.height - bottom, node) === 0) row = ancestors(node[0]);
  }
  return {bounds,row};
}

// All calculations here use top-left global coordinates, including on
// displays left of or above the primary display.
function placement(screen, target, compact, current = null) {
  const bounds = target ? target.bounds : screen;
  const row = target && target.row;
  const left = Math.max(screen.x,bounds.x);
  const right = Math.min(screen.x+screen.width,bounds.x+bounds.width);
  const top = Math.max(screen.y,bounds.y);
  const bottom = Math.min(screen.y+screen.height,bounds.y+bounds.height);
  // Keep the original control layout while the panel is open. A narrower
  // host may move underneath it, but the controls must stay on screen.
  const width = current ? current.width : Math.floor(Math.min(738, right-left-40, row ? row.width : Infinity));
  const height = compact ? (width>=680 ? 52 : 92) : (width>=680 ? 96 : 122);
  if (width < 320 || width > screen.width || right <= left || bottom-top < height+24) return null;
  const anchor = row || bounds;
  const center = anchor.x + anchor.width/2;
  const minX = width > right-left ? screen.x : left;
  const maxX = width > right-left ? screen.x+screen.width-width : right-width;
  const x = Math.round(Math.max(minX, Math.min(maxX, center-width/2)));
  const y = Math.floor(row ? row.y-height-12 : bottom-height-84);
  if (y < top || y+height > bottom) return null;
  return {x,y,width,height};
}
function panelFrame(host, compact, dry, current = null) {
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
    const center = $.NSMakePoint(anchor.x+anchor.width/2,primaryHeight-anchor.y-anchor.height/2);
    for (let i=0;i<screens.count;i++) {
      const display = screens.objectAtIndex(i);
      if ($.NSPointInRect(center,display.frame)) { screen = display.visibleFrame; break; }
    }
  }
  const frame = placement({x:screen.origin.x, y:primaryHeight-screen.origin.y-screen.size.height,
    width:screen.size.width, height:screen.size.height},target,compact,current);
  if (frame) {
    frame.y = primaryHeight-frame.y-frame.height;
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
// What each invitation looks like and says on its controls. The helper names
// one of these. Geometry, focus and the window's lifetime are the same for both.
const looks = {
  wrapped: {
    foil: [0xf6bde3,0xacf0ff,0xbcb8ff,0xfff0b7,0xacffdb,0xf7c2e2],
    paper: [0x202039,0x101120,0x090a13],
    ink: 0x0c1021, ice: 0xacf0ff, silver: 0xcfd4e6, orange: 0xffa35c,
    dots: [0xff9430,0xffffff,0x7affb3], snow: true,
    strip: '❄  Wrapped', narrow: 'Your 2026 Wrapped', spare: 'Your 2026 recap',
    command: '/2026',
    shortcuts: 'Enter opens X · /2026 + Enter opens your recap · Esc hides Wrapped for good',
    spoken: 'Wrapped shortcuts. Enter opens X. Type /2026 and press Enter for your recap. Escape hides Wrapped for good.',
    open: 'View recap', openKeys: 'Recap  /2026 ↵', openHelp: 'Open your private 2026 recap (/2026 then Enter)',
    thread: 'Our year on X  ↗', threadKeys: 'Open X  ↵', threadHelp: 'Open our year in review on X (Enter)',
    closeHelp: 'Hide Wrapped for good on this profile (Esc)',
  },
  'personal-ai': {
    foil: [0xffd9a0,0xffb38a,0xffa39a,0xffd27a,0xffe6b8,0xffb98f],
    paper: [0x402821,0x271713,0x160d0a],
    ink: 0x2a1410, ice: 0xffd9a0, silver: 0xeadbd0, orange: 0xffbd7a,
    dots: [0xff8a4c,0xfff6ea,0x6fae8f], snow: false,
    strip: 'Personal AI', narrow: 'Your AI can know you', spare: 'A private memory of you',
    command: '/me',
    shortcuts: 'Enter opens the video · /me + Enter opens yours · Esc hides this for good',
    spoken: 'Personal AI shortcuts. Enter opens the video. Type /me and press Enter to open yours. Escape hides this for good.',
    open: 'Open mine', openKeys: 'Open  /me ↵', openHelp: 'Make your private folder and open your page (/me then Enter)',
    thread: 'Watch  ↗', threadKeys: 'Watch  ↵', threadHelp: 'Watch what a Personal AI is (Enter)',
    closeHelp: 'Hide this invitation for good on this profile (Esc)',
  },
};
// Measure the actual placeholder, including the text cell's insets. A count
// and a reminder of the same length can need very different widths.
function fitSummary(field, summary, style, spare = looks.wrapped.spare) {
  const width = field.frame.size.width;
  for (const line of new Set([summary, ...summary.split(' · '), spare])) {
    field.placeholderAttributedString = style(line);
    if (Math.ceil(field.cell.cellSize.width) <= width) break;
  }
}
function run(args) {
  const [host, command, headline, summary, compact, dry, markPath] = args;
  const single = args[7] === 'single';
  const look = looks[args[9]] || looks.wrapped;
  // A YouTube id and the packaged page that plays it. Never an address.
  const filmId = /^[\w-]{11}$/.test(args[10] || '') ? args[10] : '';
  const filmPage = args[11] || '';
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const front = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
  // A session can start before macOS finishes switching applications.
  if (!dry) {
    const deadline = Date.now() + 1500;
    while (front() !== host && Date.now() < deadline) $.NSThread.sleepForTimeInterval(0.1);
    if (front() !== host) return 'not_foreground';
  }
  const parent = Number(args[8] || 0);
  const pid = Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier);
  const owner = dry ? 0 : ownerState(pid, 0, true);
  if (!dry && !owner) return 'no_window';
  const frame = panelFrame(host, compact, dry);
  if (!frame) return 'no_window';
  const {width,height} = frame;
  const wide = width >= 680;
  const strip = compact && wide;
  const rect = $.NSMakeRect(frame.x,frame.y,width,height);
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
  const foil = gradient(look.foil);
  const navy = gradient(look.paper);
  const white = rgb(0xffffff), ink = rgb(look.ink), ice = rgb(look.ice), silver = rgb(look.silver);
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
    label(look.strip, left, height-35, 14, ice, true, true);
  } else {
    const title = width < 480 ? look.narrow : headline;
    label(title, left, height-(wide ? 45 : 38), width >= 725 ? 18 : 16, white, true);
    if (left > 20) {
      if (look.snow) for (let i=0; i<9; i++) snow.push(label(i%3===0?'❄':'·',0,0,9,ice));
      // Rasterize the pilot's pixel coordinates once, then move only the
      // small image and snow layers. No per-frame drawing across the bridge.
      const colors = [null, ...look.dots.map(rgb)];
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
  field.usesSingleLineMode = true;
  field.frame = box(start,compact ? height-39 : height-(wide ? 74 : 68),end-start,22);
  fitSummary(field, summary, line => compact ? styled(line,field.font,silver) : chromatic(line,field.font), look.spare);
  field.toolTip = 'Click here for shortcuts. ' + look.shortcuts;
  field.setAccessibilityLabel(look.spoken);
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
  const orange = rgb(look.orange);
  const title = single ? 'Reveal my 2026' : look.open;
  const face = single ? font(13,true) : mono;
  const recap = button(title,cta,face,ink,1,look.openHelp);
  const close = button('×',box(width-34,strip ? 12 : height-34,28,28),font(18,false),white,2,look.closeHelp);
  const thread = button(look.thread,support,font(13,true),orange,3,look.threadHelp);
  thread.hidden = single;
  // Display key equivalents only when the panel is ready to receive them.
  function showKeys(active) {
    // Reveal the Enter destination before accepting shortcut input. Keep
    // that control present if clicking it moves focus away from the field.
    if (active) thread.hidden = false;
    recap.attributedTitle = styled(active ? look.openKeys : title,active ? font(13,true) : face,ink);
    close.attributedTitle = styled(active ? 'Esc' : '×',font(active ? 11 : 18,false),white);
    thread.attributedTitle = styled(active ? look.threadKeys : look.thread,font(13,true),orange);
  }
  // Watch turns the invitation into a small player, in the same place. When the
  // film can't play here, the helper opens its page instead. Nothing is loaded
  // before the press.
  let film = null;
  function startFilm() {
    try {
      const html = ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(filmPage,$.NSUTF8StringEncoding,null));
      if (!html || !html.includes('FILM_ID')) return null;
      ObjC.import('WebKit');
      const area = (panel.screen.isNil() ? $.NSScreen.mainScreen : panel.screen).visibleFrame;
      const bar = 52, edge = 4;
      const w = Math.floor(Math.min(720, area.size.width-40, (area.size.height-bar-60)*16/9));
      if (w < 320) return null;
      const h = Math.round((w-edge*2)*9/16) + bar + edge;
      const was = panel.frame;
      const clamp = (value, low, high) => Math.round(Math.max(low, Math.min(high, value)));
      const x = clamp(was.origin.x+was.size.width/2-w/2, area.origin.x+8, area.origin.x+area.size.width-w-8);
      const y = clamp(was.origin.y, area.origin.y+8, area.origin.y+area.size.height-h-8);
      const setup = $.WKWebViewConfiguration.alloc.init;
      setup.mediaTypesRequiringUserActionForPlayback = 0; // They already pressed Watch.
      setup.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore;
      const web = $.WKWebView.alloc.initWithFrameConfiguration(box(edge,bar,w-edge*2,h-bar-edge), setup);
      while (Number(body.subviews.count)) body.subviews.objectAtIndex(0).removeFromSuperview;
      panel.setFrameDisplay($.NSMakeRect(x,y,w,h), true);
      const go = box(w-164,9,118,34);
      paint(w, h, () => {
        const rounded = (r, radius) => $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(r,radius,radius);
        foil.drawInBezierPathAngle(rounded(box(1,1,w-2,h-2),13),-22);
        navy.drawInBezierPathAngle(rounded(box(edge,edge,w-edge*2,h-edge*2),10),-30);
        foil.drawInBezierPathAngle(rounded(go,8),-32);
      });
      body.addSubview(web);
      if (w >= 480) label('Personal AI, now in Claude-Mem', 18, 17, 14, white, true);
      button(look.open,go,mono,ink,1,look.openHelp);
      button('\u00d7',box(w-38,12,28,28),font(18,false),white,2,'Close the film (Esc)');
      frame.track = false;
      mark = null;
      // YouTube wants to know which site plays it.
      web.loadHTMLStringBaseURL($(html.replace('FILM_ID',filmId)), $.NSURL.URLWithString('https://cmem.ai/'));
      return {
        failed: () => /load$/.test(ObjC.unwrap(web.title) || ''),
        end() { web.stopLoading; web.loadHTMLStringBaseURL($(''), $()); },
      };
    } catch (_) { return null; }
  }
  let focused = false;
  function shortcut(code, value) {
    if (code === 53) return 'dismiss';
    if (code !== 36 && code !== 76) return '';
    if (value === '') return 'thread';
    if (value === look.command || value === command) return 'open';
    return '';
  }
  // JXA rounds the 64-bit NSEventMaskAny to a value with no mouse or key bits.
  // This exact integer includes every event type used by the panel.
  const eventMask = 0xffffffff;
  function nextEvent(seconds) {
    return app.nextEventMatchingMaskUntilDateInModeDequeue(
      eventMask, $.NSDate.dateWithTimeIntervalSinceNow(seconds), $.NSDefaultRunLoopMode, true);
  }
  if (dry === 'layout') {
    const initial = thread.hidden;
    showKeys(true);
    return JSON.stringify([title, initial, thread.hidden, shortcut(36, ''), shortcut(36, '/2026'), shortcut(53, '')]);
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
  if (dry === 'film') {
    const made = startFilm();
    const size = panel.frame.size;
    if (made) made.end();
    return made ? `film ${size.width}x${size.height}` : 'none';
  }
  if (dry) return result || 'ready';
  if (front() !== host || ownerState(pid, owner, true) !== 'front') return 'not_foreground';
  panel.orderFrontRegardless;
  // NSWindowOcclusionStateVisible means some part is actually on screen.
  let shown = false;
  const opened = Date.now();
  let checkLayout = opened + 500;
  let checkOwner = 0, hidden = false, wasActive = true;
  while (true) {
    if (result === 'thread' && filmId && !film) {
      film = startFilm();
      if (film) result = '';
    }
    if (result) break;
    if (film && !hidden && film.failed()) { result = 'thread'; break; }
    const now = Date.now();
    // Reading the front app is cheap, so switching apps is noticed at once.
    // Listing every window takes about 20 ms, and this can run for days.
    const active = front() === host && Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier) === pid;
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
          focused = false;
          field.stringValue = '';
          showKeys(false);
        }
      } else if (hidden) {
        panel.orderFrontRegardless;
        hidden = false;
        checkLayout = 0;
      }
      checkOwner = now + (active ? 500 : 5000);
    }
    if (hidden) {
      // Keep the run loop turning. NSWorkspace updates arrive through it.
      nextEvent(0.15);
      continue;
    }
    if (!shown && panel.isVisible && (Number(panel.occlusionState) & Number($.NSWindowOcclusionStateVisible))) {
      shown = true;
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($('visible\n').dataUsingEncoding($.NSUTF8StringEncoding));
    }
    // Only while visible. Keep the same control sizes and input focus when
    // a sidebar toggles. Never shift a button beneath an active click.
    if (frame.track && Date.now() >= checkLayout && Number($.NSEvent.pressedMouseButtons) === 0) {
      const next = panelFrame(host, compact, false, frame);
      if (next && (next.x !== frame.x || next.y !== frame.y)) {
        panel.setFrameOrigin($.NSMakePoint(next.x,next.y));
        frame.x = next.x;
        frame.y = next.y;
      }
      checkLayout = Date.now() + (now-opened < 15000 ? 500 : 1500);
    }
    if (mark && !reduced) animate((Date.now()-opened)/1000);
    // At most 25 idle animation frames per second. Input wakes the loop immediately.
    const e = nextEvent(mark && !reduced && now-opened < 15000 ? 0.04 : 0.125);
    if (!e || e.isNil()) continue;
    if (film && Number(e.type) === Number($.NSEventTypeKeyDown) && Number(e.keyCode) === 53 && panel.isKeyWindow) {
      result = 'dismiss';
      continue;
    }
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
  if (film) film.end();
  panel.orderOut(null);
  // Closing the film isn't hiding the invitation: they already watched.
  if (film && (!result || result === 'dismiss')) return 'watched';
  return result || (shown ? 'shown' : 'skip');
}
