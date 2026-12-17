import { expect, it } from 'bun:test';
import { cn } from '../../../src/ui/my-work/src/lib/utils';
import { buttonVariants } from '../../../src/ui/my-work/src/components/ui/button';
import { badgeVariants } from '../../../src/ui/my-work/src/components/ui/badge';
import { toggleVariants } from '../../../src/ui/my-work/src/components/ui/toggle';

/**
 * The primitives that carry the touch rule (touch-target-size, plan rule 6) take their 44px at once when a window
 * crosses 48rem or the pointer turns coarse. Under `transition-all` the base also animated min-height, so on PR #6587's
 * CI (Chrome on Linux draws a page at 780px first) a quiet link at 36px grew to 44px over 150ms after the switch to a
 * touch phone, and the phone tests measured it at 36–43.9px. Tailwind's `transition` keeps the colours, gradient stops,
 * opacity, focus ring (box-shadow) and press nudge (translate), and no size. home-board.browser.test.ts checks the same
 * thing in Chrome.
 */
const CONTROLS = {
  // The quiet link and the area's foot buttons are this Button.
  'Button (link, sm)': buttonVariants({ variant: 'link', size: 'sm' }),
  Button: buttonVariants(),
  Badge: badgeVariants(),
  Toggle: toggleVariants(),
};

it('every primitive with the touch rule transitions no size: `transition`, never `transition-all`', () => {
  for (const [name, classes] of Object.entries(CONTROLS)) {
    const list = cn(classes).split(' ');
    expect({ name, touchRule: list.some((entry) => entry === 'touch-target-size' || entry.endsWith(':touch-target-size')), transition: list.includes('transition'), transitionAll: list.includes('transition-all') })
      .toEqual({ name, touchRule: true, transition: true, transitionAll: false });
  }
});
