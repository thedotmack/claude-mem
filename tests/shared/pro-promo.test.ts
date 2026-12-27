import { describe, expect, it } from 'bun:test';
import {
  PRO_TRIAL_MAX_DAYS,
  PRO_TRIAL_LABEL,
  PRO_TRIAL_PITCH,
  PRO_TRIAL_URL,
  proTrialLine,
} from '../../src/shared/pro-promo.js';
import * as viewerPromo from '../../src/ui/viewer/constants/promo.js';

describe('pro trial promo copy', () => {
  it('presents the 30-day Cloud Sync trial without hedging its duration', () => {
    expect(PRO_TRIAL_MAX_DAYS).toBe(30);
    expect(PRO_TRIAL_LABEL).toBe('Try Cloud Sync free for 30 days');
    expect(PRO_TRIAL_PITCH).toBe('Try Cloud Sync free for 30 days. No card required. $12/month if you choose to continue.');
    expect(PRO_TRIAL_PITCH).not.toMatch(/free for up to|\b14 days\b/i);
  });

  it('shows a plain trial link with no tracking tags', () => {
    expect(PRO_TRIAL_URL).toBe('https://cmem.ai/cloud-sync');
    expect(proTrialLine()).toContain(' https://cmem.ai/cloud-sync');
    expect(proTrialLine()).not.toMatch(/[?&](from|utm_[a-z]+|trial)=/);
  });

  it('trims a plan before checking trial eligibility', () => {
    expect(proTrialLine(' trial ')).toBe('');
  });

  it('keeps the viewer mirror in sync with the Node-side copy', () => {
    expect(viewerPromo.PRO_TRIAL_MAX_DAYS).toBe(PRO_TRIAL_MAX_DAYS);
    expect(viewerPromo.PRO_TRIAL_LABEL).toBe(PRO_TRIAL_LABEL);
    expect(viewerPromo.PRO_TRIAL_PITCH).toBe(PRO_TRIAL_PITCH);
    expect(viewerPromo.PRO_TRIAL_SHORT).toBe(PRO_TRIAL_LABEL);
    expect(viewerPromo.PRO_TRIAL_URL).toBe(PRO_TRIAL_URL);
  });
});
