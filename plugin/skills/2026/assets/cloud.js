'use strict';
// The example is written copy, never a memory excerpt. All external links are constant.
function cloudJourney({ view, sample, context, show, close, redraw }) {
  const plan =
    'https://cmem.ai/cloud-sync/start?offer=cloud_sync_monthly&trial_entry=skills&utm_source=claude_mem_skill&utm_campaign=year_in_review_2026';
  const devices = 'https://cmem.ai/account';
  const svg = (path) =>
    `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  const icons = {
    cloud: svg('M7.5 18.5H6a4.7 4.7 0 0 1-.4-9.4A6.8 6.8 0 0 1 19 10a4.3 4.3 0 0 1-.6 8.5h-1.9M12 21V11m-4 4 4-4 4 4'),
    laptop: svg('M4 16V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10M2 17h20l-1 3H3z'),
    check: svg('M9 19H6a4.7 4.7 0 0 1-.4-9.4A6.8 6.8 0 0 1 19 10a4.3 4.3 0 0 1-.6 9H15M8 13l3 3 5-5'),
    arrow: svg('M4 12h16m-7-7 7 7-7 7'),
  };
  let current = Object.hasOwn(JOURNEYS, view) ? view : 'none';
  const external = (url, title, action, css = 'primary') =>
    `<a class="action ${css}" href="${url.replaceAll('&', '&amp;')}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" data-cloud="${action}" ${action === 'handoff' ? 'data-action="cloud"' : ''}>${title} <span aria-hidden="true">↗</span></a>`;
  const button = (id, text, css = 'primary') =>
    `<button type="button" class="action ${css}" data-cloud="${id}">${text}</button>`;

  const examples = {
    discovery: ['discovery', 'Why was the site slow?', 'Every image loaded twice.'],
    feature: ['release decision', 'What goes in the release?', 'Offline mode comes first.', 'Keep building where you left off.'],
    decision: ['decision', 'Why did we pick Friday?', 'The team wanted a full week of tests.', 'Take the reason with you, too.'],
    bugfix: ['fix', 'Why did the bug come back?', 'Old tabs kept the previous version.', 'What if your other computer knew the fix?'],
    refactor: ['design note', 'Where did the styles move?', 'All colors now live in the theme.', 'Bring the new structure with you.'],
    change: ['change note', 'What changed on mobile?', 'Search moved within thumb’s reach.', 'Remember what changed across computers.'],
  };
  function row() {
    const line = JOURNEYS[current];
    if (!line) return '';
    const [icon, heading, cta] = line;
    const { category, weekend, first } = context();
    const [noun, question, answer, idea] = examples[category] || examples.discovery;
    const title = current !== 'offer' ? heading
      : weekend ? 'What if Monday remembered Sunday?'
      : first ? 'Let the next memory follow you.'
      : idea ?? heading;
    const describe = {
      offer: weekend
        ? 'Save a ' + noun + ' on your laptop. Pick it up on your desktop without explaining it again.'
        : 'Save a ' + noun + ' here. Find it on your other computer.',
      options: 'Connect a computer or check whether your account can try Cloud Sync for free.',
      connect: 'Sign in to check access, approve this computer and verify your first sync.',
      check: 'Check for a saved memory on your account and see which computers are connected.',
      synced: 'This confirms a past sync. Connect another computer to pick up where you left off.',
    };
    const example =
      current === 'offer' && !weekend
        ? `<div class="example">
      <small class="mono">Example <span aria-hidden="true">·</span> Laptop <i aria-hidden="true"></i> Desktop</small>
      <strong>${question}</strong><span>${answer}</span>
    </div>`
        : '';
    const synced = current === 'synced';
    const disclosure =
      current === 'offer'
        ? 'cmem.ai checks eligibility. No card needed. Continue for $12/month only if you choose.'
        : 'Check your account on cmem.ai. No automatic sign-up or charge.';
    const primary = synced
      ? `<button type="button" class="action primary" data-action="cloud" aria-haspopup="dialog">${cta} ${icons.arrow}</button>`
      : sample
        ? '<span>Preview only</span>'
        : external(plan, cta, 'handoff');
    return `<section class="carry" aria-labelledby="offer-title">
      <div class="label mono">${icons[icon]} Cloud Sync</div>
      <h2 id="offer-title">${title}</h2>
      <p>${describe[current]}</p>
      ${example}
      <div class="actions">
        ${primary}
        ${current === 'offer' || current === 'options' ? button('decline', 'Keep it local', 'quiet') : ''}
      </div>
      ${synced ? '' : `<small class="terms">${disclosure} Your recap stays free and local.</small>`}
    </section>`;
  }

  function display() {
    if (current !== 'synced') return;
    show(
      'Add another computer.',
      `
      <p class="promise">Check that both computers use the same account. A past sync doesn’t prove this device is still connected.</p>
      <ol class="steps">
        <li><strong>Already installed?</strong>Choose “Check my account” below. Sign in and run the connection command in Terminal on the other computer. Approve its code.</li>
        <li><strong>Need to install or update?</strong>Run this in Terminal on the other computer. Choose Cloud Sync, then approve that computer.
          <div class="copy-command"><code>npx claude-mem install</code>${sample ? '' : button('copy', 'Copy', 'copy-btn')}</div>
          <span id="copy-status" role="status"></span>
        </li>
        <li><strong>Try a handoff.</strong>Save a non-sensitive decision here. On the other computer, open the synced observation in the local Claude-Mem viewer. Choose “Add to Trial in Review” if available and you want to count this handoff.</li>
      </ol>
      <p class="privacy-note">Cloud Sync can upload saved and new full prompts, memories, summaries and Work View data. With “Keep images” on, saved screenshots and images sync too. The separate history import is optional. Your recap stays here.</p>
      <div class="offer-actions">
        ${sample ? '' : external(plan, 'Check my account', 'account') + external(devices, 'Manage devices', 'connect', 'quiet')}
        ${button('back', 'Back to my card', 'quiet')}
      </div>`,
      'Cloud Sync',
    );
  }
  async function act(event) {
    const key = event.target.closest('[data-cloud]')?.dataset.cloud;
    if (key === 'back') close();
    if (key === 'decline') {
      current = 'none';
      redraw();
      document.querySelector('[data-action="export"]')?.focus({ preventScroll: true });
    }
    if (key === 'copy' && !sample) {
      const message = document.getElementById('copy-status');
      if (!message) return;
      try {
        await navigator.clipboard.writeText('npx claude-mem install');
        message.textContent = 'Copied. Paste in Terminal on the computer you want to connect.';
      } catch {
        message.textContent = 'Select the command and copy it manually.';
      }
    }
  }
  return { row, display, act };
}
