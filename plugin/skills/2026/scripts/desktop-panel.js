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
  const height = compact ? 84 : 148;
  const rect = $.NSMakeRect(screen.origin.x + (screen.size.width - width) / 2, screen.origin.y + 84, width, height);
  const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    rect, $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
  panel.floatingPanel = true;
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
  if (!compact) {
    label('✳  CLAUDE-MEM     /     WINTER  26', 22, 110, 13, orange);
    label(headline, 22, 75, 21, $.NSColor.whiteColor);
    label(summary, 22, 49, 15, cyan);
    label('Open your private recap on this Mac.', 22, 19, 13, $.NSColor.lightGrayColor);
  } else {
    label('❄  CMEM Wrapped', 20, 46, 14, orange);
    label(summary, 20, 19, 15, $.NSColor.whiteColor);
  }
  const reduced = $.NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  const stars = [cyan, $.NSColor.systemPinkColor, orange].map((color, i) =>
    label('✳', width - 278 + i * 3, height / 2 - 33, 52, color));
  let result = '';
  ObjC.registerSubclass({
    name: 'WrappedAction',
    methods: {
      'choose:': { types: ['void', ['id']], implementation(sender) {
        const tag = Number(sender.tag);
        if (tag === 1 || tag === 2) result = tag === 1 ? 'open' : 'dismiss';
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
  button(command + '  ↗', height / 2, 1);
  button('Hide Wrapped', height / 2 - 32, 2);
  if (dry) return result || 'ready';
  panel.orderFrontRegardless;
  const start = Date.now();
  while (!result && Date.now() - start < (compact ? 10000 : 15000) && front() === host) {
    if (!reduced) stars.forEach((star, i) => {
      star.setFrameOrigin($.NSMakePoint(width - 278 + i * 3, height / 2 - 33 + Math.sin((Date.now() - start) / 400 + i * 0.3) * 4));
    });
    const e = app.nextEventMatchingMaskUntilDateInModeDequeue(
      $.NSEventMaskAny, $.NSDate.dateWithTimeIntervalSinceNow(0.04), $.NSDefaultRunLoopMode, true);
    if (e && !e.isNil()) app.sendEvent(e);
  }
  panel.orderOut(null);
  return result;
}
