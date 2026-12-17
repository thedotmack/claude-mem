import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Header } from '../../../src/ui/viewer/components/Header.js';
import { TEAMBRAIN_START_URL } from '../../../src/ui/viewer/constants/promo.js';

describe('viewer header TeamBrain link', () => {
  it('links to the TeamBrain start page', () => {
    const html = renderToStaticMarkup(
      <Header
        isProcessing={false}
        themePreference="system"
        onThemeChange={() => {}}
        onNavigate={() => {}}
        showTeamBrainLink={true}
      />,
    );
    // The link lives in the header's "…" menu (kept in the page, hidden while the menu is closed).
    expect(html).toMatch(/class="[^"]*\bteambrain-cta\b/);
    expect(html).toContain(`href="${TEAMBRAIN_START_URL}"`);
    expect(html).toContain('>TeamBrain</span></a>');
  });
});
