import React from 'react';
import { BRAND_MARK_PATH, BRAND_MARK_TRANSFORM, BRAND_MARK_VIEW_BOX } from '../../brand-mark';

/** The claude-mem brain mark, from its one definition (src/ui/brand-mark.ts), in currentColor (the bar sets its orange). Decorative. */
export function BrandMark() {
  return (
    <svg viewBox={BRAND_MARK_VIEW_BOX} aria-hidden="true" focusable="false">
      <g transform={BRAND_MARK_TRANSFORM} fill="currentColor"><path d={BRAND_MARK_PATH} /></g>
    </svg>
  );
}
