// macOS JavaScript for Automation, executed as a file with positional arguments.
// AppKit only. No accessibility, Apple Events, synthetic keys or clipboard access.
ObjC.import('AppKit');

function run(args) {
  const [host, command, headline, summary, compact, dry] = args;
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const front = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
  if (!dry && front() !== host) return 'skip';
  const screen = $.NSScreen.mainScreen.visibleFrame;
  const width = Math.min(740, screen.size.width - 40);
  const height = compact ? 120 : 156;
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
  body.wantsLayer = true;
  body.layer.cornerRadius = 16;
  body.layer.backgroundColor = $.NSColor.colorWithCalibratedRedGreenBlueAlpha(0.055, 0.05, 0.095, 0.98).CGColor;
  function label(text, x, y, size, color) {
    const view = $.NSTextField.labelWithString(text);
    view.font = $.NSFont.boldSystemFontOfSize(size);
    view.textColor = color;
    view.sizeToFit;
    view.setFrameOrigin($.NSMakePoint(x, y));
    body.addSubview(view);
    return view;
  }
  const orange = $.NSColor.systemOrangeColor;
  const cyan = $.NSColor.systemTealColor;
  if (!compact) label('✳  CLAUDE-MEM     /     WINTER  26', 22, 124, 13, orange);
  label(compact ? '❄  CMEM Wrapped' : headline, 22, height - (compact ? 33 : 62), compact ? 16 : 20, $.NSColor.whiteColor);
  label(summary, 22, compact ? 62 : 68, 15, cyan);
  // An editable control gives a nonactivating panel a local first responder
  // only when clicked. No global hotkey, event monitor or host keystroke.
  const field = $.NSTextField.textFieldWithString('');
  field.placeholderString = 'Click here for shortcuts';
  field.frame = $.NSMakeRect(22, 32, width - 320, 24);
  field.usesSingleLineMode = true;
  body.addSubview(field);
  label('Enter → X thread    /2026 ↵ → recap    Esc → hide for good', 22, 10, 12, $.NSColor.lightGrayColor);
  const reduced = $.NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  const stars = [cyan, $.NSColor.systemPinkColor, orange].map((color, i) =>
    label('✳', width - 278 + i * 3, height / 2 - 33, 52, color));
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
  function button(title, y, tag) {
    const b = $.NSButton.buttonWithTitleTargetAction(title, target, 'choose:');
    b.tag = tag;
    b.frame = $.NSMakeRect(width - 201, y, 183, 32);
    b.bezelStyle = $.NSBezelStyleRounded;
    body.addSubview(b);
    if (dry === String(tag)) b.performClick(null);
  }
  button('Open thread on X  ↗', height / 2 + 16, 3);
  button('/2026   Your recap', height / 2 - 16, 1);
  button('Hide for good', height / 2 - 48, 2);
  function shortcut(code, value) {
    if (code === 53) return 'dismiss';
    if (code !== 36 && code !== 76) return '';
    if (value === '') return 'thread';
    if (value === '/2026' || value === command) return 'open';
    return '';
  }
  if (dry === 'focus') return JSON.stringify([panel.canBecomeKeyWindow, field.needsPanelToBecomeKey,
    panel.becomesKeyOnlyIfNeeded, panel.isKeyWindow, field.acceptsFirstResponder]);
  if (dry === 'keys') return JSON.stringify([shortcut(36, ''), shortcut(36, '/2026'),
    shortcut(53, ''), shortcut(36, '/202'), shortcut(76, command)]);
  if (dry) return result || 'ready';
  panel.orderFrontRegardless;
  const start = Date.now();
  // Allow 15 s to read the welcome, 10 s for the shorter reminder and 30 s for keyboard input.
  while (!result && Date.now() - start < (panel.isKeyWindow ? 30000 : compact ? 10000 : 15000) && front() === host) {
    if (!reduced) stars.forEach((star, i) => {
      star.setFrameOrigin($.NSMakePoint(width - 278 + i * 3, height / 2 - 33 + Math.sin((Date.now() - start) / 400 + i * 0.3) * 4));
    });
    // At most 25 idle animation frames per second. Input wakes the loop immediately.
    const e = app.nextEventMatchingMaskUntilDateInModeDequeue(
      $.NSEventMaskAny, $.NSDate.dateWithTimeIntervalSinceNow(0.04), $.NSDefaultRunLoopMode, true);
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
  }
  panel.orderOut(null);
  return result;
}
