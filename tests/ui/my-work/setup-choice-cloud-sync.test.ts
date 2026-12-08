import { describe, expect, it } from 'bun:test';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { CLOUD_SYNC_KEEP_DECISIONS } from '../../../src/shared/setup-funnel.ts';

// "Keep Cloud Sync on?" on the choice screen, after Back. The worker holds one choice per installer run and refuses a
// different one (409), so a page that comes Back after At Home + "Turn off Cloud Sync" must resend that same answer,
// even though sync is off by then and the question is no longer shown.
const compiled = buildSync({
  stdin: {
    resolveDir: resolve(import.meta.dir, '../../../src/ui/my-work'), loader: 'tsx', contents: `
      import React from 'react';
      import { renderToStaticMarkup } from 'react-dom/server';
      import { ChoiceScreen } from './src/setup/screens/choice-screen';
      export { choiceCloudSync } from './src/setup/setup-flow';
      const noop = () => {};
      export const renderChoice = (props) => renderToStaticMarkup(<ChoiceScreen branch="home" onChoose={noop} {...props} />);
    `,
  },
  tsconfig: resolve(import.meta.dir, '../../../src/ui/my-work/tsconfig.app.json'),
  bundle: true, write: false, format: 'cjs', platform: 'node',
  loader: { '.webp': 'dataurl', '.css': 'empty' }, define: { 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0].text;

function fixture() {
  const module = { exports: {} as any };
  new Function('module', 'exports', 'require', compiled)(module, module.exports, createRequire(import.meta.url));
  return module.exports;
}

const checkedSyncAnswer = (html: string) => html.match(/<input[^>]*name="cloud-sync-keep"[^>]*>/g)?.find(tag => / checked=""/.test(tag))?.match(/value="([^"]+)"/)?.[1];

describe('the choice screen after Back', () => {
  const { choiceCloudSync, renderChoice } = fixture();

  it('starts the question from the answer saved for this run', () => {
    for (const saved of CLOUD_SYNC_KEEP_DECISIONS) {
      expect(checkedSyncAnswer(renderChoice({ cloudSyncOn: true, savedCloudSync: saved }))).toBe(saved);
    }
    expect(checkedSyncAnswer(renderChoice({ cloudSyncOn: true }))).toBe('keep');
  });

  it('resends the saved answer for At Home once sync is off, so the same choice is not refused', () => {
    expect(renderChoice({ cloudSyncOn: false, savedCloudSync: 'turn-off' })).not.toContain('cloud-sync-keep');
    expect(choiceCloudSync('home', false, 'keep', 'turn-off')).toBe('turn-off');
    expect(choiceCloudSync('home', false, 'keep', undefined)).toBeUndefined();
  });

  it('sends the shown answer while sync is on, and nothing for Cloud Sync', () => {
    expect(choiceCloudSync('home', true, 'turn-off', 'keep')).toBe('turn-off');
    expect(choiceCloudSync('go', true, 'turn-off', 'turn-off')).toBeUndefined();
    expect(choiceCloudSync('go', false, 'keep', 'turn-off')).toBeUndefined();
  });
});
