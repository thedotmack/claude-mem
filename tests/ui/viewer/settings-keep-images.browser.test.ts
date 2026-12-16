import { expect, it } from 'bun:test';
import {
  chromeExecutablePath, failOnCiWithoutChrome, type DevToolsPage, type OwnedChrome,
} from '../../helpers/chrome-devtools';
import { connectLoadedSettings, launchSettingsFixture, serveSettingsFixture, showSection } from './settings-fixture';

failOnCiWithoutChrome('CI requires Chrome or Chromium for the native settings-save regression tests.');

// Image capture is on by default, and "Keep images" is the visible switch that
// turns it off. Settings shows one category at a time (16.0), so whether images
// are kept is in view from the category column the moment Settings opens
// ("Images kept"; the phone's select says "Privacy · Images kept"), the switch is one click
// away, shows the worker's value, and saves CLAUDE_MEM_MEDIA_CAPTURE_ENABLED as 'false'.
(chromeExecutablePath ? it : it.skip)('shows images are kept from the category list, one click from "Keep images", and saves turning it off', async () => {
    let posted: any;
    const { server, ready } = serveSettingsFixture({
      settings: { CLAUDE_MEM_PROVIDER: 'claude', CLAUDE_MEM_MEDIA_CAPTURE_ENABLED: 'true', CLAUDE_MEM_MEDIA_INFERENCE_ENABLED: 'false' },
      post: async request => {
        posted = await request.json();
        return Response.json({ success: true });
      },
    });
    let chrome: OwnedChrome | undefined;
    let page: DevToolsPage | undefined;
    try {
      chrome = await launchSettingsFixture(server.url.href, ready, 'claude-mem-keep-images-');
      page = await connectLoadedSettings(chrome, server.url.href);
      const { evaluate, settle, send } = page;
      // A desktop window draws the category column (headless Chrome's own window, 756px, is a phone's layout).
      await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await settle();
      const deadline = Date.now() + 10000;
      const keepImages = 'document.getElementById("CLAUDE_MEM_MEDIA_CAPTURE_ENABLED")';
      const imagesTab = '[...document.querySelectorAll(".settings-categories a")].find(link => link.firstElementChild?.textContent === "Privacy")';
      const imagesOption = 'document.querySelector(\'.settings-category-select option[value="privacy"]\').textContent';
      const listed = await evaluate(`(() => { const tab = ${imagesTab}; return { tab: !!tab, visible: tab.getBoundingClientRect().height > 0, hint: tab.querySelector('.settings-category-hint')?.textContent, option: ${imagesOption} }; })()`);
      await evaluate(showSection('Privacy'));
      while (!await evaluate(`!${keepImages}.closest('.settings-category-panel').hidden`)) {
        if (Date.now() > deadline) throw new Error('Images did not open');
        await Bun.sleep(10);
      }
      await settle();
      const shown = await evaluate(`(() => {
        const el = ${keepImages};
        if (!el) return null;
        const row = el.closest('.form-field');
        return {
          checked: el.getAttribute('aria-checked'),
          label: row.querySelector('.form-field-label').textContent,
          description: row.querySelector('.field-help').textContent,
          visible: el.getBoundingClientRect().height > 0,
          sectionOpen: !el.closest('.settings-category-panel').hidden,
        };
      })()`);
      const reviewPreview = 'document.getElementById("CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS")';
      expect(await evaluate(`${reviewPreview}.getAttribute('aria-checked')`)).toBe('false');
      await evaluate(`${reviewPreview}.click()`);
      await settle();
      await evaluate(`${keepImages}.click()`);
      await settle();
      const afterClick = await evaluate(`${keepImages}.getAttribute('aria-checked')`);
      const hintAfterClick = { hint: await evaluate(`${imagesTab}.querySelector('.settings-category-hint')?.textContent`), option: await evaluate(imagesOption) };
      await evaluate('document.querySelector(".save-btn").click()');
      while (!posted) {
        if (Date.now() > deadline) throw new Error('Save did not reach owned endpoint');
        await Bun.sleep(10);
      }
      expect(listed).toEqual({ tab: true, visible: true, hint: 'Images kept', option: 'Privacy · Images kept' });
      expect(shown).toMatchObject({ checked: 'true', label: 'Keep images', visible: true, sectionOpen: true });
      expect(hintAfterClick).toEqual({ hint: 'Images not kept', option: 'Privacy · Images not kept' });
      expect(shown.description).toContain('until their event is deleted');
      expect(shown.description).toContain('never sends images to an AI model');
      expect(afterClick).toBe('false');
      expect(posted.CLAUDE_MEM_MEDIA_CAPTURE_ENABLED).toBe('false');
      expect(posted.CLAUDE_MEM_REVIEW_STACK_IMAGE_PREVIEWS).toBe('true');
      // Turning capture off never turns inference on.
      expect(posted.CLAUDE_MEM_MEDIA_INFERENCE_ENABLED ?? 'false').toBe('false');
    } finally {
      page?.close(); await chrome?.close(); server.stop(true);
    }
}, 60000);
