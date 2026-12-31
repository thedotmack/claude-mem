import { describe, expect, it } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Header } from '../../../src/ui/viewer/components/Header.js';
import { UpdateCheckDialog } from '../../../src/ui/viewer/components/UpdateCheckDialog.js';
import {
  CLAUDE_MEM_FEEDBACK_URL,
  CLAUDE_MEM_RELEASES_URL,
  CLAUDE_MEM_UPDATE_COMMAND,
} from '../../../src/ui/update-check-contract.js';

describe('viewer header update check and feedback links', () => {
  it('renders plain feedback link and Check for updates item in the header menu', () => {
    const html = renderToStaticMarkup(
      <Header
        isProcessing={false}
        themePreference="system"
        onThemeChange={() => {}}
        onNavigate={() => {}}
      />,
    );
    expect(html).toContain(`href="${CLAUDE_MEM_FEEDBACK_URL}"`);
    expect(html).toContain('>Send feedback</span></a>');
    expect(html).toContain('>Check for updates</span></button>');
    // Feedback URL carries no tracking query parameters (AGENTS.md plain links rule).
    expect(CLAUDE_MEM_FEEDBACK_URL).not.toContain('?');
  });

  it('renders UpdateCheckDialog for update-available, up-to-date, and error states', () => {
    const availHtml = renderToStaticMarkup(
      <UpdateCheckDialog
        state={{
          phase: 'ready',
          currentVersion: '18.4.0',
          error: null,
          result: {
            status: 'update-available',
            currentVersion: '18.4.0',
            latestVersion: '18.5.0',
            updateAvailable: true,
            checkedAt: '2027-01-01T00:00:00.000Z',
            releaseUrl: `${CLAUDE_MEM_RELEASES_URL}/tag/v18.5.0`,
            updateCommand: CLAUDE_MEM_UPDATE_COMMAND,
          },
        }}
        onCheckAgain={() => {}}
        onClose={() => {}}
      />,
    );
    expect(availHtml).toContain('Update available: v18.4.0 → v18.5.0');
    expect(availHtml).toContain(CLAUDE_MEM_UPDATE_COMMAND);
    expect(availHtml).toContain(`href="${CLAUDE_MEM_RELEASES_URL}/tag/v18.5.0"`);
    expect(availHtml).toContain(`href="${CLAUDE_MEM_FEEDBACK_URL}"`);

    const upToDateHtml = renderToStaticMarkup(
      <UpdateCheckDialog
        state={{
          phase: 'ready',
          currentVersion: '18.4.0',
          error: null,
          result: {
            status: 'up-to-date',
            currentVersion: '18.4.0',
            latestVersion: '18.4.0',
            updateAvailable: false,
            checkedAt: '2027-01-01T00:00:00.000Z',
            releaseUrl: `${CLAUDE_MEM_RELEASES_URL}/tag/v18.4.0`,
            updateCommand: CLAUDE_MEM_UPDATE_COMMAND,
          },
        }}
        onCheckAgain={() => {}}
        onClose={() => {}}
      />,
    );
    expect(upToDateHtml).toContain('You are on the latest release (v18.4.0).');

    const errorHtml = renderToStaticMarkup(
      <UpdateCheckDialog
        state={{
          phase: 'error',
          currentVersion: '18.4.0',
          result: null,
          error: 'network timeout',
        }}
        onCheckAgain={() => {}}
        onClose={() => {}}
      />,
    );
    expect(errorHtml).toContain('Could not check for updates: network timeout');
  });
});
