import { describe, expect, it } from 'bun:test';
import { viewerTrialStatus, NO_VIEWER_TRIAL } from '../../../src/ui/my-work/src/live/cloud-trial-status';

const now = Date.parse('2026-12-07T00:00:00Z');
const trialEndsAt = '2026-12-25T00:00:00.000Z';

describe('trial annual upgrade capability', () => {
  it('accepts only explicit server eligibility during an active renewal window', () => {
    expect(viewerTrialStatus({ trialEndsAt, annualUpgradeAvailable: true }, now)).toEqual({ trialEndsAt, onboarding: null, annualUpgradeAvailable: true });
    for (const annualUpgradeAvailable of [undefined, false, 'true', 1, null]) {
      expect(viewerTrialStatus({ trialEndsAt, annualUpgradeAvailable }, now)).toEqual({ trialEndsAt, onboarding: null });
    }
  });
  it('never offers an annual upgrade on expired or invalid trials', () => {
    for (const end of [null, 'bad date', new Date(now).toISOString()]) {
      expect(viewerTrialStatus({ trialEndsAt: end, annualUpgradeAvailable: true }, now)).toEqual(NO_VIEWER_TRIAL);
    }
  });
});
