'use strict';
// The recap never sends data or checks an account. A deliberate click opens
// one fixed, referrer-free URL. The signed-in page resolves current access.
function cloudJourney(view, sample, tools, fromPanel = false) {
  const line = Object.hasOwn(JOURNEYS, view) ? JOURNEYS[view] : null;
  if (!line) return '';
  const [icon, heading, cta, note, details] = line;
  // Match the free recap's 30-day, no-card offer. Leave account and status links neutral.
  const plan =
    `https://cmem.ai/cloud-sync/start?offer=cloud_sync_monthly&trial_entry=${fromPanel ? 'wrapped_popup' : 'skills'}&utm_source=claude_mem_skill&utm_campaign=year_in_review_2026` +
    (view === 'offer' ? '&trial_card=0' : '');
  const svg = (path) =>
    `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  const icons = {
    cloud: svg('M7.5 18.5H6a4.7 4.7 0 0 1-.4-9.4A6.8 6.8 0 0 1 19 10a4.3 4.3 0 0 1-.6 8.5h-1.9M12 21V11m-4 4 4-4 4 4'),
    laptop: svg('M4 16V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10M2 17h20l-1 3H3z'),
    check: svg('M9 19H6a4.7 4.7 0 0 1-.4-9.4A6.8 6.8 0 0 1 19 10a4.3 4.3 0 0 1-.6 9H15M8 13l3 3 5-5'),
  };
  const synced = view === 'synced';
  const offer = view === 'offer';
  const apps = tools.length > 2 ? `your ${tools.length} tools` : tools.map((t) => t.name).join(' and ');
  let context = '';
  if (offer) {
    context = 'Pick up where you left off,<br>whichever AI agent you open next.';
  } else if (apps && !synced && view !== 'check') {
    context = view === 'connect'
      ? `Connect once to sync new memories from ${apps}.`
      : `Keep new memories from ${apps} in sync across computers.`;
  }
  const link = sample ? '<span class="terms">Preview only</span>'
    : `<a class="action ${synced ? 'quiet' : 'primary'}" href="${plan.replaceAll('&', '&amp;')}" target="_blank"
        rel="noopener noreferrer" referrerpolicy="no-referrer" data-cloud="handoff" data-action="cloud">${cta} <span aria-hidden="true">↗</span></a>`;
  return `<section class="carry${offer && !sample ? ' trial-offer' : ''}" aria-labelledby="offer-title">
    <div class="label mono">${icons[icon]} Cloud Sync</div>
    <h2 id="offer-title">${heading}</h2>
    ${context ? `<p class="sync-context">${context}</p>` : ''}
    <div class="actions">${link}</div>
    ${note ? `<small class="terms">${note}${details ? '<br>' + details : ''}</small>` : ''}
    ${offer || view === 'options'
      ? '<button type="button" data-cloud="decline" class="dismiss" aria-label="Dismiss Cloud Sync">×</button>' : ''}
  </section>`;
}
