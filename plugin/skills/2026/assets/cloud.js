'use strict';
// The local recap never checks an account. A deliberate click opens
// one fixed, referrer-free URL. The signed-in page resolves current access.
function cloudJourney(view, sample, tools, fromPanel = false) {
  const line = Object.hasOwn(JOURNEYS, view) ? JOURNEYS[view] : null;
  if (!line) return '';
  const [icon, heading, cta, note, details] = line;
  const svg = (path) =>
    `<svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
  const icons = {
    cloud: svg('M7.5 18.5H6a4.7 4.7 0 0 1-.4-9.4A6.8 6.8 0 0 1 19 10a4.3 4.3 0 0 1-.6 8.5h-1.9M12 21V11m-4 4 4-4 4 4'),
    laptop: svg('M4 16V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10M2 17h20l-1 3H3z'),
    check: svg('M9 19H6a4.7 4.7 0 0 1-.4-9.4A6.8 6.8 0 0 1 19 10a4.3 4.3 0 0 1-.6 9H15M8 13l3 3 5-5'),
  };
  const synced = view === 'synced';
  const offer = view === 'offer';
  const invite = offer || view === 'options';
  // Only invitations use the trial paths. Existing setup and sync history
  // lead to sign-in for the requested task, even if access has changed.
  const trial = fromPanel ? 'https://cmem.ai/2026/sync/popup' : 'https://cmem.ai/2026/sync';
  const destination = invite ? trial : view === 'connect' ? 'https://cmem.ai/connect' : 'https://cmem.ai/account';
  // Tool names come from the private local view, never the share projection.
  const named = tools.slice(0, 2).map(t => t.name);
  const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const start = escape(named[0] || 'Your agent');
  const next = escape(named[1] || (named[0] === 'Claude Code' ? 'Codex' : 'Claude Code'));
  const handoff = invite ? `<div class="agent-flow" aria-hidden="true">
      <span>${start}</span><i></i><b>Claude-Mem</b><i></i><span>${next}</span>
    </div>` : '';
  const context = invite
    ? (named.length
      ? `Make a decision in ${start}. Pick up in ${next} without explaining it all over again.`
      : 'Pick up where you left off in your next connected agent.')
    : view === 'connect' ? (named.length
      ? `Bring what you learned in ${named.map(escape).join(' and ')} to your next connected agent.`
      : 'Give your next connected agent the context you already built.') : '';
  const link = sample ? '<span class="terms">Preview only</span>'
    : `<a class="action ${synced ? 'quiet' : 'primary'}" href="${destination}" target="_blank"
        rel="noopener noreferrer" referrerpolicy="no-referrer" data-cloud="handoff" data-action="cloud">${cta} <span aria-hidden="true">↗</span></a>`;
  return `<section class="carry${invite && !sample ? ' trial-offer' : ''}" aria-labelledby="offer-title">
    <div class="label mono">${icons[icon]} Cloud Sync</div>
    <h2 id="offer-title">${heading}</h2>
    ${context ? `<p class="sync-context">${context}</p>` : ''}
    ${handoff}
    <div class="actions">${link}</div>
    ${note ? `<small class="terms">${note}${details ? '<br>' + details : ''}</small>` : ''}
    ${offer || view === 'options'
      ? '<button type="button" data-cloud="decline" class="dismiss" aria-label="Dismiss Cloud Sync">×</button>' : ''}
  </section>`;
}
