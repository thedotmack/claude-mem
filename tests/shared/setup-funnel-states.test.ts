// The setup funnel's state lists live once in src/shared/setup-funnel.ts (state-machines.md). These checks keep
// the worker's request check and running-scan rule on that definition instead of a restated copy.
import { describe, expect, it } from 'bun:test';
import {
  SETUP_CHECKOUT_REPORT_STATES,
  SETUP_CHECKOUT_STATES,
  SETUP_SCAN_PHASES,
  setupScanActive,
  type SetupScanPhase,
} from '../../src/shared/setup-funnel.js';

describe('setup funnel state definitions', () => {
  it('reports every checkout state the installer can send, and never the page’s request', () => {
    expect([...SETUP_CHECKOUT_REPORT_STATES]).toEqual(['waiting', 'paid', 'failed']);
    expect(SETUP_CHECKOUT_STATES.filter(state => state !== 'requested')).toEqual([...SETUP_CHECKOUT_REPORT_STATES]);
  });

  it('treats every scan phase but idle, done and failed as active, with awaiting-consent optional', () => {
    const resting: SetupScanPhase[] = ['idle', 'done', 'failed'];
    for (const phase of SETUP_SCAN_PHASES) {
      const active = !resting.includes(phase);
      expect(setupScanActive(phase)).toBe(active && phase !== 'awaiting-consent');
      expect(setupScanActive(phase, true)).toBe(active);
    }
  });
});
